import { ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";

// A confirmed discount fulfills the affected quantity without increasing accepted stock.
export async function updateAcceptance(
  c: PoolClient,
  orderId: string,
  reference: string,
) {
  const status = (
    await c.query(
      `SELECT EXISTS(SELECT 1 FROM order_lines WHERE order_id=$1 AND quantity>0) AS planned,
    EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=$1 AND l.quantity >
      (SELECT coalesce(sum(sl.accepted),0) FROM allocations a JOIN shipment_lines sl ON sl.allocation_id=a.id WHERE a.order_line_id=l.id)
      + (SELECT coalesce(sum(ia.quantity),0) FROM issue_actions ia JOIN delivery_issues i ON i.id=ia.issue_id
         JOIN shipment_lines sl ON sl.id=i.shipment_line_id JOIN allocations a ON a.id=sl.allocation_id
         WHERE a.order_line_id=l.id AND ia.action='discount')) AS outstanding,
    EXISTS(SELECT 1 FROM milestones WHERE order_id=$1 AND trigger_condition='acceptance' AND triggered_at IS NOT NULL) AS triggered`,
      [orderId],
    )
  ).rows[0];
  if (status.outstanding && status.triggered)
    throw new ConflictException("验收款已触发，请先办理合同调整");
  if (status.planned && !status.outstanding)
    await c.query(
      "UPDATE milestones SET triggered_at=clock_timestamp(),trigger_reference=$2 WHERE order_id=$1 AND trigger_condition='acceptance' AND triggered_at IS NULL",
      [orderId, reference],
    );
}
