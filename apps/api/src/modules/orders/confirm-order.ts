import { ConflictException } from "@nestjs/common";
import { audit, requireRole } from "../../common/access";
import {
  Actor,
  Payload,
  code,
  date,
  eligible,
  fail,
  found,
  id,
  integer,
  items,
  lockBatches,
  logStock,
  once,
  scope,
  stock,
  str,
} from "../inventory/stock";

type Request = { user: Actor };
const manage = (user: Actor) => requireRole(user, "admin", "sales");
export async function confirmOrder(req: Request, b: Payload, key: string) {
  manage(req.user);
  return once(req.user, "order.create", key, b, async (c) => {
    const quote = found(
      (
        await c.query(
          `SELECT q.*,p.owner_id,q.valid_until>=timezone('Asia/Shanghai',clock_timestamp())::date AS valid FROM quotes q JOIN projects p ON p.id=q.project_id WHERE q.id=$1 FOR UPDATE OF q`,
          [id(b.quoteId)],
        )
      ).rows[0],
    );
    scope(req.user, quote.owner_id);
    if (quote.status !== "published" || !quote.valid)
      fail("只能从有效的已发布报价下单");
    if (
      (await c.query("SELECT id FROM orders WHERE quote_id=$1", [quote.id]))
        .rowCount
    )
      throw new ConflictException("该报价已生成订单");
    const lines = (
      await c.query(
        "SELECT * FROM quote_lines WHERE quote_id=$1 AND kind='tree' ORDER BY id",
        [quote.id],
      )
    ).rows;
    const planned = items(b.allocations, "批次分配"),
      milestones = items(b.milestones, "付款节点"),
      delivery = date(b.deliveryDate, "合同交期");
    const total = milestones.reduce(
      (s, m) =>
        s + integer(m.amountCents, "节点金额", 1, Number.MAX_SAFE_INTEGER),
      0,
    );
    if (total !== Number(quote.total_cents))
      fail("付款节点合计须等于含税报价总额");
    if (planned.some((p) => !lines.some((l) => l.id === p.quoteLineId)))
      fail("分配了其他报价明细");
    await lockBatches(
      c,
      planned.map((a) => a.batchId),
    );
    const order = (
      await c.query(
        `INSERT INTO orders(code,project_id,quote_id,customer_confirmation,contract_ref,delivery_date,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,code,version`,
        [
          code("DD"),
          quote.project_id,
          quote.id,
          str(b.customerConfirmation, "客户确认"),
          str(b.contractRef, "合同依据"),
          delivery,
          req.user.id,
        ],
      )
    ).rows[0];
    for (const l of lines) {
      const plans = planned.filter((p) => p.quoteLineId === l.id);
      if (
        plans.reduce((s, p) => s + integer(p.quantity, "分配量", 1), 0) !==
        Number(l.quantity)
      )
        fail("每个报价苗木行须完整分配");
      const line = (
        await c.query(
          "INSERT INTO order_lines(order_id,quote_line_id,quantity,unit_price_cents,tax_bps) VALUES($1,$2,$3,$4,$5) RETURNING id, planned_arrival_on::text",
          [order.id, l.id, l.quantity, l.unit_price_cents, l.tax_bps],
        )
      ).rows[0];
      for (const p of plans) {
        const batch = await stock(c, p.batchId);
        await eligible(
          c,
          batch,
          l.spec,
          l.inquiry_line_id,
          line.planned_arrival_on,
        );
        if (p.reservationId) {
          const changed = await c.query(
            `UPDATE reservations SET status='converted' WHERE id=$1 AND inquiry_line_id=$2 AND batch_id=$3 AND quantity=$4 AND status='active' AND expires_at>clock_timestamp() RETURNING id`,
            [id(p.reservationId), l.inquiry_line_id, batch.id, p.quantity],
          );
          if (!changed.rowCount)
            throw new ConflictException("预留已到期、数量不符或已处理");
          await logStock(
            c,
            req.user,
            batch.id,
            "convert",
            0,
            0,
            `预留转锁 ${p.quantity} 株`,
            p.reservationId,
          );
        }
        const free = await stock(c, batch.id);
        if (p.quantity > free.available)
          throw new ConflictException(
            `${batch.code} 当前可承诺 ${free.available} 株`,
          );
        const a = (
          await c.query(
            "INSERT INTO allocations(order_line_id,batch_id,quantity,unit_cost_cents,reservation_id,cost_confirmed) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
            [
              line.id,
              batch.id,
              p.quantity,
              batch.unit_cost_cents,
              p.reservationId || null,
              batch.cost_confirmed,
            ],
          )
        ).rows[0];
        await logStock(
          c,
          req.user,
          batch.id,
          "lock",
          0,
          0,
          `订单锁定 ${p.quantity} 株`,
          a.id,
        );
      }
    }
    for (const m of milestones) {
      if (!["contract", "acceptance", "manual"].includes(m.triggerCondition))
        fail("付款节点触发条件无效");
      await c.query(
        "INSERT INTO milestones(order_id,name,amount_cents,due_date,trigger_condition,triggered_at) VALUES($1,$2,$3,$4,$5,CASE WHEN $5='contract' THEN clock_timestamp() END)",
        [
          order.id,
          str(m.name, "节点名称"),
          m.amountCents,
          date(m.dueDate, "付款日期"),
          m.triggerCondition,
        ],
      );
    }
    await audit(c, req.user, "order.confirm", "order", order.id, {
      quote: quote.id,
      allocations: planned.length,
    });
    return order;
  });
}
