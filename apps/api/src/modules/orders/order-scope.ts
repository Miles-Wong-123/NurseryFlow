import { ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Actor, found, id, scope } from "../inventory/stock";

export async function scopedOrder(
  c: Pick<PoolClient, "query">,
  user: Actor,
  key: string,
  lock = false,
) {
  const row = found(
    (
      await c.query(
        `SELECT o.*,p.owner_id,p.name AS project_name,p.delivery_location FROM orders o JOIN projects p ON p.id=o.project_id WHERE o.id=$1 ${lock ? "FOR UPDATE OF o" : ""}`,
        [id(key)],
      )
    ).rows[0],
  );
  scope(user, row.owner_id);
  if (
    lock &&
    (await c.query("SELECT id FROM settlements WHERE order_id=$1", [key]))
      .rowCount
  )
    throw new ConflictException("订单已完成结算");
  return row;
}
