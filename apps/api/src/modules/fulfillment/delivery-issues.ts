import { ConflictException } from "@nestjs/common";
import { audit, requireRole } from "../../common/access";
import {
  Actor,
  Payload,
  checkVersion,
  code,
  date,
  eligible,
  fail,
  found,
  id,
  integer,
  lockBatches,
  logStock,
  once,
  stock,
  str,
} from "../inventory/stock";
import { updateAcceptance } from "./acceptance-milestones";
import { lineWithOrder } from "./shipment-line";
type Request = { user: Actor };
const operate = (u: Actor) => requireRole(u, "nursery", "admin");
export async function handleDeliveryIssue(
  req: Request,
  key: string,
  b: Payload,
  idem: string,
) {
  if (b.action === "discount") requireRole(req.user, "finance", "admin");
  else operate(req.user);
  id(key);
  return once(req.user, "issue.action." + key, idem, b, async (c) => {
    const record = found(
      (
        await c.query(
          "SELECT shipment_line_id FROM delivery_issues WHERE id=$1",
          [key],
        )
      ).rows[0],
    );
    const { order, line } = await lineWithOrder(
      c,
      req.user,
      record.shipment_line_id,
    );
    checkVersion(b.version, order);
    const i = found(
      (
        await c.query("SELECT * FROM delivery_issues WHERE id=$1 FOR UPDATE", [
          key,
        ])
      ).rows[0],
    );
    if (i.status === "closed") throw new ConflictException("差异工单已关闭");
    const reason = str(b.reason, "处理依据"),
      action = b.action;
    let qty = 0,
      discount = 0,
      related: string | null = null;
    // Each discrepancy has its own replacement entitlement. A failed replacement creates a new discrepancy.
    const bookings = (
      await c.query(
        "SELECT coalesce(sum(quantity),0)::int AS total FROM allocations WHERE issue_id=$1",
        [key],
      )
    ).rows[0].total;
    const discounts = (
      await c.query(
        "SELECT coalesce(sum(quantity),0)::int AS total FROM issue_actions WHERE issue_id=$1 AND action='discount'",
        [key],
      )
    ).rows[0].total;
    if (action === "replace") {
      qty = integer(b.quantity, "补发量", 1, i.quantity - bookings - discounts);
      await lockBatches(c, [b.batchId]);
      const batch = await stock(c, b.batchId);
      const q = (
        await c.query(
          "SELECT q.spec,q.inquiry_line_id FROM quote_lines q JOIN order_lines l ON l.quote_line_id=q.id WHERE l.id=$1",
          [line.order_line_id],
        )
      ).rows[0];
      await eligible(
        c,
        batch,
        q.spec,
        q.inquiry_line_id,
        date(b.deliveryDate, "补发交期"),
      );
      if (qty > batch.available)
        throw new ConflictException(`可承诺余量为 ${batch.available} 株`);
      related = (
        await c.query(
          "INSERT INTO allocations(order_line_id,batch_id,quantity,unit_cost_cents,issue_id,cost_confirmed) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
          [
            line.order_line_id,
            batch.id,
            qty,
            batch.unit_cost_cents,
            key,
            batch.cost_confirmed,
          ],
        )
      ).rows[0].id;
      await logStock(
        c,
        req.user,
        batch.id,
        "replacement",
        0,
        0,
        `补发锁定 ${qty} 株：${reason}`,
        key,
      );
    } else if (action === "return") {
      if (i.kind !== "rejected") fail("只有已拒收实物可退回");
      qty = integer(b.quantity, "退回量", 1, i.quantity - i.returned);
      await lockBatches(c, [line.batch_id]);
      related = (
        await c.query(
          `INSERT INTO batches(code,plot_id,parent_id,species,source,planted_on,manager,ready_date,on_hand,unit_cost_cents,cost_confirmed) SELECT $2,$3,b.id,b.species,'退苗待检',b.planted_on,b.manager,b.ready_date,$4,a.unit_cost_cents,a.cost_confirmed FROM batches b JOIN allocations a ON a.id=$5 WHERE b.id=$1 RETURNING id`,
          [line.batch_id, code("TH"), id(b.plotId), qty, line.allocation_id],
        )
      ).rows[0].id;
      await c.query(
        "UPDATE delivery_issues SET returned=returned+$2 WHERE id=$1",
        [key, qty],
      );
      await logStock(
        c,
        req.user,
        related!,
        "return",
        qty,
        0,
        reason,
        key,
        line.batch_id,
      );
    } else if (action === "discount") {
      qty = integer(
        b.quantity,
        "折让数量",
        1,
        i.quantity - bookings - discounts,
      );
      discount = integer(
        b.discountCents,
        "折让金额",
        1,
        Number.MAX_SAFE_INTEGER,
      );
      const milestoneId = id(b.milestoneId);
      found(
        (
          await c.query(
            "SELECT id FROM milestones WHERE id=$1 AND order_id=$2 FOR UPDATE",
            [milestoneId, order.id],
          )
        ).rows[0],
      );
      const balance = (
        await c.query(
          "SELECT balance_cents FROM finance_node_balances WHERE id=$1",
          [milestoneId],
        )
      ).rows[0];
      if (!balance || discount > Number(balance.balance_cents))
        fail("折让超过节点未收余额");
      related = (
        await c.query(
          "INSERT INTO milestone_adjustments(milestone_id,delta_cents,reason,author_id) VALUES($1,$2,$3,$4) RETURNING id",
          [
            milestoneId,
            -discount,
            "交付工单 " + key + "：" + reason,
            req.user.id,
          ],
        )
      ).rows[0].id;
    } else if (action === "close") {
      const pending = (
        await c.query(
          `SELECT coalesce(sum(a.quantity),0)-coalesce((SELECT sum(sl.quantity) FROM shipment_lines sl JOIN allocations repl ON repl.id=sl.allocation_id WHERE repl.issue_id=$1 AND sl.accepted IS NOT NULL),0) AS outstanding FROM allocations a WHERE a.issue_id=$1`,
          [key],
        )
      ).rows[0].outstanding;
      if (Number(pending) > 0) fail("补发仍待出圃或验收");
      await c.query("UPDATE delivery_issues SET status='closed' WHERE id=$1", [
        key,
      ]);
    } else fail("未知差异处理操作");
    const logged = (
      await c.query(
        "INSERT INTO issue_actions(issue_id,action,reason,quantity,discount_cents,related_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [key, action, reason, qty, discount, related, req.user.id],
      )
    ).rows[0];
    if (action === "discount") await updateAcceptance(c, order.id, key);
    await c.query("UPDATE orders SET version=version+1 WHERE id=$1", [
      order.id,
    ]);
    await audit(c, req.user, "issue." + action, "issue", key, {
      reason,
      qty,
      related,
    });
    return logged;
  });
}
