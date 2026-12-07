import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Response } from "express";
import { pool } from "../../common/db";
import {
  checkCsrf,
  csrfFor,
  digest,
  IdentityRequest,
  limited,
  requestToken,
  validateOrigin,
} from "./session";

@Injectable()
export class IdentityGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<IdentityRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    const path = req.path.replace(/\/$/, "");
    if (req.method === "GET" && /^\/api\/v1\/health\/(live|ready)$/.test(path))
      return true;
    const login = req.method === "POST" && path === "/api/v1/auth/login";
    const write = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (login) validateOrigin(req);
    const sourceKey = digest(
      (login ? "login:" : "api:") +
        (req.ip ?? req.socket.remoteAddress ?? "local"),
    );
    const {
      rows: [window],
    } = await pool.query(
      `
      INSERT INTO source_rate(source_hash,started_at,request_count) VALUES($1,clock_timestamp(),1)
      ON CONFLICT(source_hash) DO UPDATE SET
        started_at=CASE WHEN source_rate.started_at < clock_timestamp()-interval '1 minute' THEN clock_timestamp() ELSE source_rate.started_at END,
        request_count=CASE WHEN source_rate.started_at < clock_timestamp()-interval '1 minute' THEN 1 ELSE source_rate.request_count+1 END
      RETURNING request_count, GREATEST(1,ceil(extract(epoch from started_at+interval '1 minute'-clock_timestamp())))::int AS retry`,
      [sourceKey],
    );
    if (window.request_count > (login ? 30 : 600)) limited(res, window.retry);
    res.setHeader("Cache-Control", "no-store");
    if (login) return true;
    const token = requestToken(req);
    if (!token) throw new UnauthorizedException("请先登录");
    req.sessionHash = digest(token);
    const {
      rows: [user],
    } = await pool.query(
      `
      UPDATE app_session s SET last_seen_at=clock_timestamp() FROM app_user u
      WHERE s.user_id=u.id AND u.enabled AND s.token_hash=$1
      AND s.last_seen_at>clock_timestamp()-interval '8 hours' AND s.created_at>clock_timestamp()-interval '24 hours'
      RETURNING u.id,u.username,u.display_name AS "displayName",u.role,u.must_change_password AS "mustChangePassword"`,
      [req.sessionHash],
    );
    if (!user) throw new UnauthorizedException("登录已失效，请重新登录");
    req.user = user;
    req.csrfToken = csrfFor(token);
    if (write) {
      validateOrigin(req);
      checkCsrf(req, req.csrfToken);
    }
    if (
      user.mustChangePassword &&
      ![
        "/api/v1/auth/me",
        "/api/v1/auth/password",
        "/api/v1/auth/logout",
      ].includes(path)
    ) {
      throw new ForbiddenException("请先修改临时密码");
    }
    return true;
  }
}
