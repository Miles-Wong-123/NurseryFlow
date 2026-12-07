import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { User } from "@nurseryflow/contracts";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { transaction } from "../../common/db";

export type Actor = User;
export type Payload = Record<string, any>;
export function fail(message: string): never {
  throw new BadRequestException(message);
}
export function str(value: unknown, label: string, max = 1000) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    fail(`请填写有效的${label}`);
  return value.trim();
}
export function id(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
  )
    fail("记录编号无效");
  return value;
}
export function integer(
  value: unknown,
  label: string,
  min = 0,
  max = 2147483647,
) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    fail(`${label}须为 ${min} 至 ${max} 的整数`);
  return value;
}
export function optionalMeasure(value: unknown, label: string): number | null {
  if (value == null || value === "") return null;
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !Number.isFinite(Number(value)) ||
    Number(value) <= 0
  )
    fail(label + "须为正数");
  return Number(value);
}
export function date(value: unknown, label: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail(`请填写${label}`);
  const d = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(+d) || d.toISOString().slice(0, 10) !== value)
    fail(`${label}无效`);
  return value;
}
export function items(value: unknown, label: string): Payload[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 500 ||
    value.some((v) => !v || typeof v !== "object" || Array.isArray(v))
  )
    fail(`请核对${label}`);
  return value;
}
export function checkVersion(expected: unknown, row: { version: number }) {
  if (integer(expected, "版本", 1) !== row.version)
    throw new ConflictException("数据已变化，请重新载入后核对");
}
export function code(prefix: string) {
  return (
    prefix +
    "-" +
    randomUUID().slice(0, 8).toUpperCase() +
    randomUUID().slice(0, 4).toUpperCase()
  );
}
export function scope(user: Actor, owner: string) {
  if (user.role === "sales" && user.id !== owner)
    throw new ForbiddenException("无权访问此项目");
}
export function found<T>(value: T | undefined): T {
  if (!value) throw new NotFoundException("记录不存在");
  return value;
}
export async function lockBatches(c: PoolClient, ids: string[]) {
  const keys = [...new Set(ids.map(id))].sort();
  const result = await c.query(
    "SELECT id FROM batches WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
    [keys],
  );
  if (result.rowCount !== keys.length)
    throw new NotFoundException("批次不存在");
}
export async function logStock(
  c: PoolClient,
  user: Actor,
  batchId: string,
  action: string,
  physical: number,
  qualified: number,
  reason: string,
  ref?: string,
  related?: string,
) {
  await c.query(
    "INSERT INTO inventory_ledger(batch_id,action,on_hand_delta,qualified_delta,reason,operator_id,reference_id,related_batch_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [batchId, action, physical, qualified, reason, user.id, ref, related],
  );
}
function sorted(value: any): any {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted(value[k])]),
    );
  return value;
}
export async function once(
  user: Actor,
  operation: string,
  keyValue: unknown,
  body: Payload,
  run: (c: PoolClient) => Promise<any>,
) {
  const key = str(keyValue, "幂等请求键", 160);
  const digest = createHash("sha256")
    .update(JSON.stringify(sorted(body)))
    .digest("hex");
  return transaction(async (c) => {
    const params = [user.id, operation, key];
    const inserted = await c.query(
      "INSERT INTO stock_requests(actor_id,operation,request_key,digest) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [...params, digest],
    );
    if (!inserted.rowCount) {
      const row = (
        await c.query(
          "SELECT digest,result FROM stock_requests WHERE actor_id=$1 AND operation=$2 AND request_key=$3",
          params,
        )
      ).rows[0];
      if (row.digest !== digest)
        throw new ConflictException("同一请求键的提交内容不同");
      return row.result;
    }
    const result = await run(c);
    await c.query(
      "UPDATE stock_requests SET result=$4 WHERE actor_id=$1 AND operation=$2 AND request_key=$3",
      [...params, JSON.stringify(result)],
    );
    return result;
  });
}
export async function proof(
  c: PoolClient,
  value: unknown,
  kind: string,
  owner: string,
) {
  const key = id(value);
  const r = await c.query(
    "SELECT id FROM attachment WHERE id=$1 AND kind=$2 AND owner_id=$3",
    [key, kind, owner],
  );
  if (!r.rowCount) fail("请选择属于本记录的凭证");
  return key;
}
export async function stock(c: PoolClient, batchId: string) {
  return found(
    (
      await c.query("SELECT * FROM inventory_with_cost WHERE id=$1", [
        id(batchId),
      ])
    ).rows[0],
  );
}
export async function eligible(
  c: PoolClient,
  b: Payload,
  spec: Payload,
  lineId: string,
  deliveryDate: string,
) {
  if (
    b.paused ||
    !b.measurement_valid ||
    civil(b.ready_date) > deliveryDate ||
    (spec.tree_shape && !b.photo_verified)
  )
    fail("批次暂停、待复测、缺少树形照片或无法按交期出圃");
  const {
    rows: [check],
  } = await c.query(
    `SELECT rules.missing,rules.mismatch,s.approved_spec=measured_spec(b) AND length(trim(s.customer_confirmation))>0 AS substitute
     FROM inventory_with_cost b CROSS JOIN LATERAL check_measured_spec(b,$3::jsonb) rules
     LEFT JOIN inquiry_substitutions s ON s.batch_id=b.id AND s.inquiry_line_id=$1 WHERE b.id=$2`,
    [lineId, b.id, spec],
  );
  if (check.missing.length) fail(check.missing.join("；"));
  if (check.mismatch.length && !check.substitute)
    fail("规格不符且没有客户替代确认：" + check.mismatch.join("；"));
}
export function civil(value: any): string {
  if (typeof value === "string") return value.slice(0, 10);
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
}
