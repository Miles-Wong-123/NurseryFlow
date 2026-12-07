import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import sharp from "sharp";

type Access = { cookie: string; csrf: string; id: string };
const url = process.env.TEST_DATABASE_URL;
test(
  "PostgreSQL sessions, first password, account lifecycle, scoped files and immutable audit",
  { skip: !url },
  async (t) => {
    const schema = "identity_test_" + randomUUID().replaceAll("-", "");
    const adminDb = new Pool({ connectionString: url });
    await adminDb.query("CREATE SCHEMA " + schema);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", "-csearch_path=" + schema);
    process.env.DATABASE_URL = scoped.href;
    process.env.NODE_ENV = "test";
    const dir = await mkdtemp(join(tmpdir(), "nurseryflow-attachments-"));
    process.env.ATTACHMENT_DIR = dir;
    const { pool } = await import("../../common/db");
    t.after(async () => {
      await pool.end();
      await adminDb.query("DROP SCHEMA " + schema + " CASCADE");
      await adminDb.end();
      await rm(dir, { recursive: true, force: true });
    });
    const migrations = resolve(__dirname, "../../../prisma/migrations");
    for (const folder of (await readdir(migrations, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()) {
      await pool.query(
        await readFile(join(migrations, folder, "migration.sql"), "utf8"),
      );
    }
    const { IdentityController } = await import("./identity.controller");
    const { IdentityGuard } = await import("./identity.guard");
    const { AttachmentsController } =
      await import("../attachments/attachments.controller");
    const { AuditController } = await import("../audit/audit.controller");
    const { hashPassword, digest } = await import("./session");
    @Module({
      controllers: [IdentityController, AttachmentsController, AuditController],
      providers: [{ provide: APP_GUARD, useClass: IdentityGuard }],
    })
    class IdentityTestModule {}
    const app = await NestFactory.create(IdentityTestModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    t.after(() => app.close());
    const origin = await app.getUrl();
    process.env.PUBLIC_ORIGIN = origin;
    const pass = "temporary-test-password";
    const finalPass = "changed-test-password";
    await pool.query(
      "INSERT INTO app_user(username,display_name,role,password_hash) VALUES('admin','管理员','admin',$1)",
      [await hashPassword(pass)],
    );
    async function request(
      path: string,
      method = "GET",
      access?: Access,
      data?: unknown,
      otherHeaders: Record<string, string> = {},
    ) {
      const headers: Record<string, string> = {
        origin,
        ...(access
          ? { cookie: access.cookie, "x-csrf-token": access.csrf }
          : {}),
      };
      const body =
        data instanceof FormData
          ? data
          : data === undefined
            ? undefined
            : JSON.stringify(data);
      if (typeof body === "string")
        headers["content-type"] = "application/json";
      return fetch(origin + "/api/v1" + path, {
        method,
        headers: { ...headers, ...otherHeaders },
        body,
      });
    }
    async function session(response: Response): Promise<Access> {
      const payload = (await response.json()) as any;
      assert.equal(response.status, 200, JSON.stringify(payload));
      const cookie = response.headers.get("set-cookie")!;
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /SameSite=Lax/i);
      assert.equal(typeof payload.user.password_hash, "undefined");
      return {
        cookie: cookie.split(";")[0],
        csrf: payload.csrfToken,
        id: payload.user.id,
      };
    }
    const login = (name: string, password = pass) =>
      request("/auth/login", "POST", undefined, {
        username: name,
        password,
      }).then(session);
    const change = (s: Access) =>
      request("/auth/password", "POST", s, {
        currentPassword: pass,
        newPassword: finalPass,
      }).then(session);
    assert.equal((await request("/accounts")).status, 401);
    const initial = await login("admin");
    assert.equal((await request("/accounts", "GET", initial)).status, 403);
    assert.equal((await request("/auth/me", "GET", initial)).status, 200);
    assert.equal(
      (
        await request(
          "/auth/password",
          "POST",
          initial,
          { currentPassword: pass, newPassword: finalPass },
          { "x-csrf-token": "" },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await request(
          "/auth/password",
          "POST",
          initial,
          { currentPassword: pass, newPassword: finalPass },
          { origin: "https://other.invalid" },
        )
      ).status,
      403,
    );
    const admin = await change(initial);
    assert.equal((await request("/auth/me", "GET", initial)).status, 401);
    const accounts: Record<string, Access> = {};
    for (const [name, role] of [
      ["sales-a", "sales"],
      ["sales-b", "sales"],
      ["nursery", "nursery"],
      ["finance", "finance"],
    ]) {
      const created = await request("/accounts", "POST", admin, {
        username: name,
        role,
        displayName: name,
        password: pass,
      });
      assert.equal(created.status, 201, await created.text());
      accounts[name] = await change(await login(name));
      assert.equal(
        (await request("/accounts", "GET", accounts[name])).status,
        403,
      );
    }
    assert.equal((await request("/accounts", "GET", admin)).status, 200);
    const sales = accounts["sales-a"];
    const other = accounts["sales-b"];
    const {
      rows: [customer],
    } = await pool.query(
      "INSERT INTO customers(name,owner_id) VALUES('试点',$1) RETURNING id",
      [sales.id],
    );
    const {
      rows: [project],
    } = await pool.query(
      "INSERT INTO projects(customer_id,name,owner_id,source,delivery_location) VALUES($1,'绿化项目',$2,'测试','园区') RETURNING id",
      [customer.id, sales.id],
    );
    const {
      rows: [quote],
    } = await pool.query(
      `INSERT INTO quotes(project_id,customer_name,project_name,delivery_location,version,status,valid_until,terms,service_scope,term_days,total_cents,net_cents,estimated_cost_cents,rule_snapshot,exceptions,author_id)
    VALUES ($1,'试点','绿化项目','园区',1,'published',current_date,'现付','送苗',1,1500,1500,1000,'{}','{}',$2) RETURNING id`,
      [project.id, sales.id],
    );
    const {
      rows: [order],
    } = await pool.query(
      "INSERT INTO orders(code,project_id,quote_id,customer_confirmation,contract_ref,delivery_date,created_by) VALUES('O-TEST',$1,$2,'确认','合同',current_date,$3) RETURNING id",
      [project.id, quote.id, sales.id],
    );
    const contractPath = "/attachments/contract/" + order.id;
    async function fileUpload(access: Access, bytes: Uint8Array) {
      const form = new FormData();
      form.set(
        "file",
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
        "合同.png",
      );
      return request(contractPath, "POST", access, form);
    }
    const pic = await sharp({
      create: { width: 5, height: 4, channels: 3, background: "#729455" },
    })
      .png()
      .toBuffer();
    assert.equal(
      (await fileUpload(sales, Buffer.from("invalid image"))).status,
      400,
    );
    const file = await fileUpload(sales, pic);
    const proof = (await file.json()) as any;
    assert.equal(file.status, 201, JSON.stringify(proof));
    assert.equal(proof.filename, "合同.png");
    const path = proof.downloadUrl.replace("/api/v1", "");
    const direct = await request(path, "GET", sales);
    assert.equal(direct.status, 200);
    assert.deepEqual(Buffer.from(await direct.arrayBuffer()), pic);
    assert.equal((await request(path)).status, 401);
    assert.equal((await request(path, "GET", other)).status, 404);
    assert.equal((await request(path, "GET", accounts.nursery)).status, 403);
    assert.equal((await request(contractPath, "GET", other)).status, 404);
    assert.equal(
      (await request(contractPath, "GET", accounts.finance)).status,
      200,
    );
    assert.equal((await fileUpload(accounts.finance, pic)).status, 403);
    const audit = await request(
      "/audit?entity=contract&entityId=" + order.id,
      "GET",
      admin,
    );
    const events = (await audit.json()) as any;
    assert.equal(events.items[0].actorName, "sales-a");
    assert.equal(events.items[0].details.attachmentId, proof.id);
    assert.equal((await request("/audit", "GET", sales)).status, 403);
    await assert.rejects(
      pool.query("UPDATE audit_event SET details='{}'"),
      /immutable/,
    );
    await assert.rejects(pool.query("DELETE FROM audit_event"), /immutable/);
    await assert.rejects(pool.query("TRUNCATE audit_event"), /immutable/);

    const patch = async (id: string, data: Record<string, unknown>) => {
      const {
        rows: [record],
      } = await pool.query("SELECT version FROM app_user WHERE id=$1", [id]);
      return request("/accounts/" + id, "PATCH", admin, {
        version: record.version,
        ...data,
      });
    };
    assert.equal((await patch(other.id, { role: "finance" })).status, 200);
    assert.equal((await request("/auth/me", "GET", other)).status, 401);
    const replaced = await login("sales-b", finalPass);
    assert.equal((await patch(other.id, { password: pass })).status, 200);
    assert.equal((await request("/auth/me", "GET", replaced)).status, 401);
    const reset = await login("sales-b");
    assert.equal(
      (await request("/attachments/contract/" + order.id, "GET", reset)).status,
      403,
    );
    assert.equal((await patch(other.id, { enabled: false })).status, 200);
    assert.equal((await request("/auth/me", "GET", reset)).status, 401);
    assert.equal((await patch(admin.id, { enabled: false })).status, 409);
    await pool.query(
      "UPDATE app_session SET last_seen_at=now()-interval '8 hours' WHERE token_hash=$1",
      [digest(sales.cookie.split("=")[1])],
    );
    assert.equal((await request("/auth/me", "GET", sales)).status, 401);
    const renewed = await login("sales-a", finalPass);
    await pool.query(
      "UPDATE app_session SET created_at=now()-interval '24 hours' WHERE user_id=$1",
      [sales.id],
    );
    assert.equal((await request("/auth/me", "GET", renewed)).status, 401);
    assert.equal(
      (await request("/auth/logout", "POST", accounts.nursery)).status,
      200,
    );
    assert.equal(
      (await request("/auth/me", "GET", accounts.nursery)).status,
      401,
    );
    for (let attempt = 1; attempt <= 5; attempt++) {
      const response = await request("/auth/login", "POST", undefined, {
        username: "unknown",
        password: pass,
      });
      assert.equal(response.status, attempt < 5 ? 401 : 429);
      if (attempt < 5)
        assert.equal(
          ((await response.json()) as any).message,
          "账号或密码错误",
        );
      else assert.equal(response.headers.get("retry-after"), "900");
    }
    process.env.NODE_ENV = "production";
    const missingOrigin = await fetch(origin + "/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: finalPass }),
    });
    assert.equal(missingOrigin.status, 403);
    const secure = await request("/auth/login", "POST", undefined, {
      username: "admin",
      password: finalPass,
    });
    assert.equal(secure.status, 200);
    assert.match(secure.headers.get("set-cookie")!, /Secure/);
  },
);
