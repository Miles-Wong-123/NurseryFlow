import type { PoolClient } from "pg";
import { Actor, found, id } from "../inventory/stock";
import { scopedOrder } from "../orders/order-scope";

export async function lineWithOrder(c: PoolClient, u: Actor, lineId: string) {
  const relation = found(
    (
      await c.query(
        "SELECT s.order_id FROM shipment_lines sl JOIN shipments s ON s.id=sl.shipment_id WHERE sl.id=$1",
        [id(lineId)],
      )
    ).rows[0],
  );
  const order = await scopedOrder(c, u, relation.order_id, true);
  const line = found(
    (
      await c.query(
        `SELECT sl.*,s.ship_date,a.issue_id,a.order_line_id,a.batch_id FROM shipment_lines sl JOIN shipments s ON s.id=sl.shipment_id JOIN allocations a ON a.id=sl.allocation_id WHERE sl.id=$1`,
        [lineId],
      )
    ).rows[0],
  );
  return { order, line };
}
