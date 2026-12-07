import { ConflictException } from "@nestjs/common";
import { audit, requireRole } from "../../common/access";
import {
  Actor,
  Payload,
  checkVersion,
  civil,
  code,
  date,
  eligible,
  fail,
  id,
  integer,
  items,
  lockBatches,
  logStock,
  once,
  optionalMeasure,
  stock,
  str,
} from "../inventory/stock";
import { scopedOrder } from "../orders/order-scope";
type Request = { user: Actor };
const operate = (u: Actor) => requireRole(u, "nursery", "admin");
export async function dispatchShipment(req: Request, b: Payload, key: string) {
  operate(req.user);
  return once(req.user, "shipment.create", key, b, async (c) => {
    const order = await scopedOrder(c, req.user, b.orderId, true);
    checkVersion(b.version, order);
    if (order.status === "cancelled") fail("订单已取消");
    const plan = items(b.lines, "发运行"),
      allocationIds = plan.map((p) => id(p.allocationId));
    if (new Set(allocationIds).size !== plan.length)
      fail("同一车次的分配行重复");
    const allocations = (
      await c.query(
        `SELECT a.*,q.spec,q.inquiry_line_id FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN quote_lines q ON q.id=l.quote_line_id WHERE l.order_id=$1 AND a.id=ANY($2::uuid[])`,
        [order.id, allocationIds],
      )
    ).rows;
    if (allocations.length !== plan.length) fail("请选择本单的挖装明细");
    await lockBatches(
      c,
      allocations.map((a) => a.batch_id),
    );
    const shipDate = date(b.shipDate, "出圃日期");
    const clock = (
      await c.query(
        `SELECT $1::date<=timezone('Asia/Shanghai',clock_timestamp())::date AS elapsed,
      ($1::date-measurement_days)::date::text AS oldest FROM inventory_settings`,
        [shipDate],
      )
    ).rows[0];
    if (!clock.elapsed) fail("实际出圃日期不能在未来");
    const r = (
      await c.query(
        "INSERT INTO shipments(order_id,code,vehicle,ship_date,documents,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,code",
        [
          order.id,
          code("CC"),
          str(b.vehicle, "车牌或车次"),
          shipDate,
          str(b.documents, "随车资料"),
          req.user.id,
        ],
      )
    ).rows[0];
    for (const p of plan) {
      const a = allocations.find((row) => row.id === p.allocationId),
        qty = integer(p.quantity, "实发量", 1);
      const batch = await stock(c, a.batch_id);
      await eligible(c, batch, a.spec, a.inquiry_line_id, shipDate);
      const actualRootBall = optionalMeasure(
        p.actualRootBallCm,
        "出圃实测土球直径",
      );
      if (
        a.spec.min_root_ball_cm != null &&
        (actualRootBall === null ||
          actualRootBall < Number(a.spec.min_root_ball_cm))
      )
        fail(
          batch.code +
            " 出圃实测土球直径须至少 " +
            a.spec.min_root_ball_cm +
            " cm",
        );
      const measured = civil(batch.measured_on);
      if (measured > shipDate || measured < clock.oldest)
        fail("出圃日期不在实测有效期内");
      if (
        qty > a.quantity - a.shipped ||
        qty > batch.on_hand ||
        qty > batch.qualified ||
        batch.paused
      )
        throw new ConflictException("实物、合格量、未发锁定量不足或批次暂停");
      await c.query("UPDATE allocations SET shipped=shipped+$2 WHERE id=$1", [
        a.id,
        qty,
      ]);
      await c.query(
        "UPDATE batches SET on_hand=on_hand-$2,qualified=qualified-$2,version=version+1 WHERE id=$1",
        [a.batch_id, qty],
      );
      const sl = (
        await c.query(
          "INSERT INTO shipment_lines(shipment_id,allocation_id,quantity,actual_root_ball_cm) VALUES($1,$2,$3,$4) RETURNING id",
          [r.id, a.id, qty, actualRootBall],
        )
      ).rows[0];
      await logStock(
        c,
        req.user,
        a.batch_id,
        "ship",
        -qty,
        -qty,
        `车次 ${r.code}`,
        sl.id,
      );
    }
    await c.query("UPDATE orders SET version=version+1 WHERE id=$1", [
      order.id,
    ]);
    await audit(c, req.user, "shipment.create", "shipment", r.id, {
      order: order.id,
      lines: plan,
    });
    return r;
  });
}
