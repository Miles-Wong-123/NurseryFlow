import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import type { Response } from "express";
import * as argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { pool, transaction } from "../../common/db";
import { audit, requireRole } from "../../common/access";
import {
  checkId,
  checkPassword,
  checkUsername,
  csrfFor,
  digest,
  hashPassword,
  IdentityRequest,
  limited,
  newSession,
  setCookie,
  userFields,
} from "./session";

const roles = ["admin", "boss", "sales", "nursery", "finance"];
const accountFields = userFields + ',enabled,version,created_at AS "createdAt"';
let dummyHash: Promise<string> | undefined;

function checkProfile(displayName: unknown, role: unknown) {
  if (
    typeof displayName !== "string" ||
    !displayName.trim() ||
    displayName.trim().length > 80
  )
    throw new BadRequestException("请填写 1 至 80 字的姓名");
  if (typeof role !== "string" || !roles.includes(role))
    throw new BadRequestException("请选择有效岗位");
  return displayName.trim();
}

@Controller()
export class IdentityController {
  @Post("auth/login")
  @HttpCode(200)
  async login(
    @Req() req: IdentityRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Record<string, unknown> = {},
  ) {
    const username =
      typeof body.username === "string"
        ? body.username.trim().toLowerCase().slice(0, 128)
        : "";
    const password =
      typeof body.password === "string" && body.password.length <= 256
        ? body.password
        : "";
    const key = digest(
      (req.ip ?? req.socket.remoteAddress ?? "") + "\0" + username,
    );
    const result = await transaction(async (client) => {
      // Serialize each account/source pair across API replicas, including unknown usernames.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [key],
      );
      await client.query(
        "DELETE FROM login_failures WHERE updated_at<clock_timestamp()-interval '1 day'",
      );
      await client.query(
        "DELETE FROM source_rate WHERE started_at<clock_timestamp()-interval '1 day'",
      );
      await client.query(
        "DELETE FROM app_session WHERE last_seen_at<=clock_timestamp()-interval '8 hours' OR created_at<=clock_timestamp()-interval '24 hours'",
      );
      const {
        rows: [lock],
      } = await client.query(
        `SELECT ceil(extract(epoch FROM blocked_until-clock_timestamp()))::int AS retry
        FROM login_failures WHERE pair_hash=$1 AND blocked_until>clock_timestamp()`,
        [key],
      );
      if (lock) return { retry: Number(lock.retry) };
      const {
        rows: [user],
      } = await client.query(
        "SELECT " +
          userFields +
          ",password_hash,enabled FROM app_user WHERE username=$1 FOR UPDATE",
        [username],
      );
      const hash =
        user?.password_hash ??
        (await (dummyHash ??= hashPassword(randomBytes(32).toString("hex"))));
      const valid = await argon2.verify(hash, password);
      if (!user?.enabled || !valid) {
        const {
          rows: [attempt],
        } = await client.query(
          `
          INSERT INTO login_failures(pair_hash,attempts) VALUES($1,ARRAY[clock_timestamp()])
          ON CONFLICT(pair_hash) DO UPDATE SET attempts=ARRAY(SELECT v FROM unnest(login_failures.attempts) v
            WHERE v>clock_timestamp()-interval '15 minutes') || clock_timestamp(),updated_at=clock_timestamp(),blocked_until=NULL
          RETURNING cardinality(attempts) AS count`,
          [key],
        );
        if (attempt.count >= 5) {
          await client.query(
            "UPDATE login_failures SET blocked_until=clock_timestamp()+interval '15 minutes' WHERE pair_hash=$1",
            [key],
          );
          return { retry: 900 };
        }
        return { denied: true };
      }
      await client.query("DELETE FROM login_failures WHERE pair_hash=$1", [
        key,
      ]);
      const { password_hash: _hash, enabled: _enabled, ...profile } = user;
      return { user: profile, token: await newSession(client, user.id) };
    });
    if (result.retry) limited(res, result.retry);
    if (!result.token || !result.user)
      throw new UnauthorizedException("账号或密码错误");
    setCookie(res, result.token);
    return { user: result.user, csrfToken: csrfFor(result.token) };
  }

  @Get("auth/me")
  me(@Req() req: IdentityRequest) {
    return { user: req.user, csrfToken: req.csrfToken };
  }

  @Post("auth/logout")
  @HttpCode(200)
  async logout(
    @Req() req: IdentityRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    await pool.query("DELETE FROM app_session WHERE token_hash=$1", [
      req.sessionHash,
    ]);
    setCookie(res, "", true);
    return { ok: true };
  }

  @Post("auth/password")
  @HttpCode(200)
  async password(
    @Req() req: IdentityRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Record<string, unknown> = {},
  ) {
    const current = body.currentPassword;
    const next = body.newPassword;
    checkPassword(next);
    if (typeof current !== "string" || current.length > 256)
      throw new BadRequestException("请输入当前密码");
    if (current === next)
      throw new BadRequestException("新密码须与当前密码不同");
    const result = await transaction(async (client) => {
      const {
        rows: [record],
      } = await client.query(
        "SELECT password_hash,enabled FROM app_user WHERE id=$1 FOR UPDATE",
        [req.user.id],
      );
      const session = await client.query(
        "SELECT 1 FROM app_session WHERE token_hash=$1",
        [req.sessionHash],
      );
      if (!record?.enabled || !session.rowCount)
        throw new UnauthorizedException("请重新登录");
      if (!(await argon2.verify(record.password_hash, current)))
        throw new BadRequestException("当前密码错误");
      const {
        rows: [user],
      } = await client.query(
        "UPDATE app_user SET password_hash=$2,must_change_password=false,version=version+1 WHERE id=$1 RETURNING " +
          userFields,
        [req.user.id, await hashPassword(next)],
      );
      await client.query("DELETE FROM app_session WHERE user_id=$1", [user.id]);
      await audit(client, req.user, "password-changed", "account", user.id, {});
      return { user, token: await newSession(client, user.id) };
    });
    setCookie(res, result.token);
    return { user: result.user, csrfToken: csrfFor(result.token) };
  }

  @Get("accounts")
  async accounts(@Req() req: IdentityRequest) {
    requireRole(req.user, "admin");
    return (
      await pool.query(
        "SELECT " +
          accountFields +
          " FROM app_user ORDER BY created_at,username",
      )
    ).rows;
  }

  @Post("accounts")
  async create(
    @Req() req: IdentityRequest,
    @Body() body: Record<string, unknown> = {},
  ) {
    requireRole(req.user, "admin");
    const username = checkUsername(body.username);
    const name = checkProfile(body.displayName, body.role);
    const password = body.password;
    checkPassword(password);
    const hashed = await hashPassword(password);
    return transaction(async (client) => {
      const {
        rows: [user],
      } = await client.query(
        `INSERT INTO app_user(username,display_name,role,password_hash) VALUES($1,$2,$3,$4)
        ON CONFLICT(username) DO NOTHING RETURNING ` + accountFields,
        [username, name, body.role, hashed],
      );
      if (!user) throw new ConflictException("账号已存在");
      await audit(client, req.user, "account-created", "account", user.id, {
        username,
        displayName: name,
        role: user.role,
      });
      return user;
    });
  }

  @Patch("accounts/:id")
  async update(
    @Req() req: IdentityRequest,
    @Param("id") id: string,
    @Body() body: Record<string, unknown> = {},
  ) {
    requireRole(req.user, "admin");
    checkId(id);
    const keys = Object.keys(body);
    if (
      !keys.some((k) =>
        ["role", "displayName", "enabled", "password"].includes(k),
      ) ||
      keys.some(
        (k) =>
          !["role", "displayName", "enabled", "password", "version"].includes(
            k,
          ),
      )
    )
      throw new BadRequestException("请选择账户变更项");
    const newPassword = body.password;
    if (newPassword !== undefined) checkPassword(newPassword);
    const hashed =
      typeof newPassword === "string"
        ? await hashPassword(newPassword)
        : undefined;
    return transaction(async (client) => {
      // All edits serialize the last-admin check so concurrent demotions cannot remove every administrator.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('account-administration',0))",
      );
      const {
        rows: [before],
      } = await client.query(
        "SELECT " + accountFields + " FROM app_user WHERE id=$1 FOR UPDATE",
        [id],
      );
      if (!before) throw new NotFoundException("找不到账户");
      if (body.version !== before.version)
        throw new ConflictException("账号资料已变化，请刷新后核对");
      const role = body.role ?? before.role;
      const name = checkProfile(body.displayName ?? before.displayName, role);
      const enabled =
        body.enabled === undefined ? before.enabled : body.enabled;
      if (typeof enabled !== "boolean")
        throw new BadRequestException("账户状态无效");
      if (
        before.enabled &&
        before.role === "admin" &&
        (!enabled || role !== "admin")
      ) {
        const others = await client.query(
          "SELECT 1 FROM app_user WHERE role='admin' AND enabled AND id<>$1 LIMIT 1",
          [id],
        );
        if (!others.rowCount)
          throw new ConflictException("至少须保留一个启用中的管理员");
      }
      const {
        rows: [user],
      } = await client.query(
        `UPDATE app_user SET role=$2,display_name=$3,enabled=$4,
        password_hash=COALESCE($5,password_hash),must_change_password=(must_change_password OR $5 IS NOT NULL),version=version+1
        WHERE id=$1 RETURNING ` + accountFields,
        [id, role, name, enabled, hashed ?? null],
      );
      if (role !== before.role || enabled !== before.enabled || hashed)
        await client.query("DELETE FROM app_session WHERE user_id=$1", [id]);
      await audit(client, req.user, "account-updated", "account", id, {
        before: {
          displayName: before.displayName,
          role: before.role,
          enabled: before.enabled,
        },
        after: { displayName: name, role, enabled },
        passwordReset: Boolean(hashed),
      });
      return user;
    });
  }
}
