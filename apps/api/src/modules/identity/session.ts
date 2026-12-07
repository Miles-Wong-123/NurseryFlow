import {
  BadRequestException,
  ForbiddenException,
  HttpException,
} from "@nestjs/common";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import * as argon2 from "argon2";
import type { User } from "@nurseryflow/contracts";

export type IdentityRequest = Request & {
  user: User;
  csrfToken: string;
  sessionHash: string;
};
export const userFields =
  'id,username,display_name AS "displayName",role,must_change_password AS "mustChangePassword"';
export const cookieName = "nurseryflow_session";
export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
export function csrfFor(token: string) {
  return digest("csrf:" + token);
}
export function checkCsrf(request: Request, expected: string) {
  const supplied = request.get("x-csrf-token") ?? "";
  if (
    !/^[0-9a-f]{64}$/.test(supplied) ||
    !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
  ) {
    throw new ForbiddenException("页面校验已过期，请刷新后重试");
  }
}
export function validateOrigin(req: Request) {
  const supplied = req.get("origin");
  const production = process.env.NODE_ENV === "production";
  if (!supplied && !production) return;
  const expected =
    process.env.PUBLIC_ORIGIN ||
    (!production && req.protocol + "://" + req.get("host"));
  if (!expected || supplied !== expected)
    throw new ForbiddenException("请求来源无效");
}
export function requestToken(request: Request): string {
  return (
    request
      .get("cookie")
      ?.match(/(?:^|;\s*)nurseryflow_session=([a-f0-9]{64})(?:;|$)/)?.[1] ?? ""
  );
}
export function setCookie(response: Response, value: string, clear = false) {
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
  };
  if (clear) response.clearCookie(cookieName, options);
  else
    response.cookie(cookieName, value, {
      ...options,
      maxAge: 24 * 3600 * 1000,
    });
}
export async function newSession(client: PoolClient, userId: string) {
  const token = randomBytes(32).toString("hex");
  await client.query(
    "INSERT INTO app_session(token_hash,user_id) VALUES($1,$2)",
    [digest(token), userId],
  );
  return token;
}
export function checkPassword(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    [...value].length < 12 ||
    [...value].length > 128
  ) {
    throw new BadRequestException("密码须为 12 至 128 个字符");
  }
}
export function checkUsername(input: unknown) {
  const value = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9_.-]{1,63}$/.test(value))
    throw new BadRequestException(
      "账号须为 2 至 64 位字母、数字、点、下划线或连字符",
    );
  return value;
}
export function hashPassword(value: string) {
  return argon2.hash(value, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}
export function checkId(id: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw new BadRequestException("记录编号无效");
}
export function limited(response: Response, retryAfter: number): never {
  response.setHeader("Retry-After", String(retryAfter));
  throw new HttpException(
    { statusCode: 429, message: "请求过于频繁，请稍后再试", retryAfter },
    429,
  );
}
