import { transaction } from "../../common/db";
import { once } from "../inventory/stock";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { User } from "@nurseryflow/contracts";
import type { PoolClient } from "pg";
import { requireRole } from "../../common/access";

import { id } from "../sales/inquiry";

export type Request = { user: User };
export const read = (u: User) => requireRole(u, "finance", "admin", "boss");
export const write = (u: User) => requireRole(u, "finance", "admin");
export function amount(v: unknown, minimum = 1) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < minimum)
    throw new BadRequestException("金额必须为有效的整数分");
  return v;
}
async function unlockedOrder(c: PoolClient, orderId: string) {
  const {
    rows: [o],
  } = await c.query(
    "SELECT * FROM orders WHERE id=$1 AND status<>'cancelled' FOR UPDATE",
    [id(orderId)],
  );
  if (!o) throw new ConflictException("订单已取消或不存在");
  return o;
}
export async function lockedNode(c: PoolClient, nodeId: string) {
  const {
    rows: [lookup],
  } = await c.query("SELECT order_id FROM milestones WHERE id=$1", [
    id(nodeId),
  ]);
  if (!lookup) throw new NotFoundException("节点不存在");
  await unlockedOrder(c, lookup.order_id);
  await c.query("SELECT id FROM milestones WHERE id=$1 FOR UPDATE", [nodeId]);
  return (
    await c.query("SELECT * FROM finance_node_balances WHERE id=$1", [nodeId])
  ).rows[0];
}
export async function unsettled(c: PoolClient, orderId: string) {
  await unlockedOrder(c, orderId);
  if (
    (await c.query("SELECT id FROM settlements WHERE order_id=$1", [orderId]))
      .rowCount
  )
    throw new ConflictException("财务已确认最终结算");
}

// Keeps money-entry retries in the same transaction as the ledger changes.
export function ledgerWrite<T>(
  user: User,
  operation: string,
  key: string | undefined,
  body: Record<string, unknown>,
  writeEntry: (c: PoolClient) => Promise<T>,
): Promise<T> {
  return key
    ? once(user, operation, key, body, writeEntry)
    : transaction(writeEntry);
}
