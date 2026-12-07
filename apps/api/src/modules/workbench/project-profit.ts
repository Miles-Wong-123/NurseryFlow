import type { ProjectProfit } from "@nurseryflow/contracts";
import { db } from "../../common/db";

/** Aggregate once per order to keep split shipments and receipts from multiplying profit. */
export async function projectProfits(): Promise<ProjectProfit[]> {
  const { rows } = await db.query(`
    SELECT p.id, p.code, p.name, sum(f.estimated_profit_cents)::text estimated,
           sum(f.current_profit_cents)::text current,
           CASE WHEN count(f.settled_profit_cents)=count(*) THEN sum(f.settled_profit_cents)::text END settled,
           bool_or(f.pending_stock_batches > 0) missing_cost,
           json_agg(json_build_object('id',o.id,'code',o.code) ORDER BY o.created_at DESC) orders
    FROM projects p JOIN orders o ON o.project_id=p.id JOIN order_profits f ON f.order_id=o.id
    WHERE o.status <> 'cancelled'
    GROUP BY p.id ORDER BY max(o.created_at) DESC LIMIT 20`);
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    estimatedCents: Number(row.estimated),
    currentCents: row.missing_cost ? null : Number(row.current),
    settledCents: row.settled === null ? null : Number(row.settled),
    orders: row.orders,
  }));
}
