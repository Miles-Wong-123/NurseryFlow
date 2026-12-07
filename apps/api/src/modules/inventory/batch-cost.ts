import { audit, requireRole } from "../../common/access";
import {
  Actor,
  Payload,
  checkVersion,
  id,
  integer,
  lockBatches,
  once,
  stock,
  str,
} from "./stock";
export function confirmBatchCost(
  user: Actor,
  batchId: string,
  body: Payload,
  key: string,
) {
  requireRole(user, "finance", "admin");
  id(batchId);
  return once(user, "batch.cost." + batchId, key, body, async (c) => {
    const cents = integer(body.unitCostCents, "单位成本（分）"),
      basis = str(body.basis, "成本凭证或归集依据");
    // The same batch lock serializes reservations, locks, dispatch, and cost confirmation.
    await lockBatches(c, [batchId]);
    const before = await stock(c, batchId);
    checkVersion(body.version, before);
    await c.query(
      "UPDATE batches SET unit_cost_cents=$2,cost_confirmed=true,version=version+1 WHERE id=$1",
      [batchId, cents],
    );
    const pending = await c.query(
      `UPDATE allocations a SET unit_cost_cents=$2,cost_confirmed=true FROM order_lines l
      WHERE a.batch_id=$1 AND NOT a.cost_confirmed AND a.order_line_id=l.id
      AND NOT EXISTS(SELECT 1 FROM settlements s WHERE s.order_id=l.order_id) RETURNING a.id`,
      [batchId, cents],
    );
    await audit(c, user, "batch.cost", "batch", batchId, {
      basis,
      previous: before.cost_confirmed ? before.unit_cost_cents : null,
      unitCostCents: cents,
      confirmedAllocations: pending.rows.map((r) => r.id),
    });
    return { id: batchId, version: before.version + 1, unitCostCents: cents };
  });
}
