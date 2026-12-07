import { ConflictException } from "@nestjs/common";
import { audit, requireRole } from "../../common/access";
import { updateAcceptance } from "../fulfillment/acceptance-milestones";
import {
  Actor,
  Payload,
  checkVersion,
  civil,
  eligible,
  fail,
  found,
  id,
  integer,
  items,
  lockBatches,
  logStock,
  once,
  stock,
  str,
} from "../inventory/stock";
import { scopedOrder } from "./order-scope";

type Request = { user: Actor };
const manage = (user: Actor) => requireRole(user, "admin", "sales");
export async function adjustOrder(
  req: Request,
  oid: string,
  b: Payload,
  key: string,
) {
  manage(req.user);
  id(oid);
  return once(req.user, "order.adjust." + oid, key, b, async (c) => {
    const order = await scopedOrder(c, req.user, oid, true);
    checkVersion(b.version, order);
    if (order.status === "cancelled") fail("订单已取消");
    const reason = str(b.reason, "变更原因");
    const rows = (
      await c.query(
        `SELECT a.*,q.quantity AS quoted,l.planned_arrival_on,q.spec,q.inquiry_line_id FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN quote_lines q ON q.id=l.quote_line_id WHERE l.order_id=$1 AND a.issue_id IS NULL`,
        [oid],
      )
    ).rows;
    const plans =
      b.cancel === true
        ? rows.map((a) => ({ allocationId: a.id, quantity: a.shipped }))
        : items(b.allocations, "数量变更");
    if (new Set(plans.map((p) => p.allocationId)).size !== plans.length)
      fail("重复的分配明细");
    if (
      b.cancel === true &&
      (
        await c.query(
          "SELECT 1 FROM finance_node_balances WHERE order_id=$1 AND paid_cents>0",
          [oid],
        )
      ).rowCount
    )
      fail("合同节点已核销，请先办理冲销");
    if (b.cancel === true && rows.some((a) => a.shipped > 0))
      fail("已有出圃记录，请调整未发部分或登记差异");
    await lockBatches(
      c,
      rows.map((a) => a.batch_id),
    );
    for (const p of plans) {
      const a = found(rows.find((r) => r.id === p.allocationId)),
        qty = integer(p.quantity, "目标数量");
      if (qty < a.shipped) fail("目标数量低于已发量，请走交付差异或合同调整");
      const delta = qty - a.quantity,
        batch = await stock(c, a.batch_id);
      if (delta > 0) {
        await eligible(
          c,
          batch,
          a.spec,
          a.inquiry_line_id,
          civil(a.planned_arrival_on),
        );
        if (delta > batch.available)
          throw new ConflictException(`可承诺余量为 ${batch.available} 株`);
      }
      await c.query("UPDATE allocations SET quantity=$2 WHERE id=$1", [
        a.id,
        qty,
      ]);
      a.quantity = qty;
      await logStock(
        c,
        req.user,
        batch.id,
        "adjust",
        0,
        0,
        `${reason}（变动 ${delta} 株）`,
        a.id,
      );
    }
    for (const lineId of new Set(rows.map((a) => a.order_line_id))) {
      const list = rows.filter((a) => a.order_line_id === lineId),
        qty = list.reduce((s, a) => s + a.quantity, 0);
      if (qty > Number(list[0].quoted))
        fail("计划数量超过原报价，请办理合同调整");
      await c.query("UPDATE order_lines SET quantity=$2 WHERE id=$1", [
        lineId,
        qty,
      ]);
    }
    if (!b.cancel) await updateAcceptance(c, oid, "供货数量调整：" + reason);
    const r = (
      await c.query(
        "UPDATE orders SET version=version+1,status=$2 WHERE id=$1 RETURNING id,version,status",
        [oid, b.cancel === true ? "cancelled" : "adjusted"],
      )
    ).rows[0];
    await audit(c, req.user, "order.adjust", "order", oid, { plans, reason });
    return r;
  });
}
