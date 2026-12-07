import { Headers } from "@nestjs/common";
import { ledgerWrite } from "./finance-access";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  NotFoundException,
  Param,
  Post,
  Req,
} from "@nestjs/common";

import { audit } from "../../common/access";
import { transaction } from "../../common/db";
import { day, field, id, Payload } from "../sales/inquiry";
import { checkAllocation } from "./ledger";

import { Request, write, amount, lockedNode } from "./finance-access";
@Controller("finance")
export class PaymentController {
  @Post("payments") async payment(
    @Req() { user }: Request,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const r = (
        await c.query(
          `INSERT INTO payments(customer_id,reference,received_on,amount_cents,author_id)
        SELECT id,$2,$3,$4,$5 FROM customers WHERE id=$1 ON CONFLICT(reference) DO NOTHING RETURNING *`,
          [
            id(b.customer_id),
            field(b.reference, "银行流水号"),
            day(b.received_on),
            amount(b.amount_cents),
            user.id,
          ],
        )
      ).rows[0];
      if (!r) throw new ConflictException("客户不存在或流水号已登记");
      await audit(c, user, "receive", "payment", r.id, {
        reference: r.reference,
        amount_cents: r.amount_cents,
      });
      return r;
    });
  }
  @Post("payments/:id/allocate") async allocate(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
    @Headers("idempotency-key") requestKey?: string,
  ) {
    write(user);
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 200)
      throw new BadRequestException("请选择 1 至 200 个节点");
    const targets = b.lines.map((l: Payload) => ({
      id: id(l?.milestone_id),
      amount: amount(l?.amount_cents),
    }));
    const ids = targets.map((l) => l.id);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException("一次分配中不能重复选择节点");
    return ledgerWrite(
      user,
      "finance.allocate." + key,
      requestKey,
      b,
      async (c) => {
        const {
          rows: [p],
        } = await c.query(
          "SELECT id,customer_id FROM payments WHERE id=$1 FOR UPDATE",
          [id(key)],
        );
        if (!p) throw new NotFoundException("到账记录不存在");
        await c.query(
          `SELECT o.id FROM orders o WHERE EXISTS(SELECT 1 FROM milestones m WHERE m.order_id=o.id AND m.id=ANY($1::uuid[])) ORDER BY o.id FOR UPDATE`,
          [ids],
        );
        await c.query(
          "SELECT id FROM milestones WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
          [ids],
        );
        const balances = (
          await c.query(
            `SELECT n.id,n.balance_cents FROM finance_node_balances n JOIN orders o ON o.id=n.order_id JOIN projects p ON p.id=o.project_id
        WHERE n.id=ANY($1::uuid[]) AND p.customer_id=$2`,
            [ids, p.customer_id],
          )
        ).rows;
        if (balances.length !== ids.length)
          throw new BadRequestException("节点必须属于到账客户的有效订单");
        const {
          rows: [payment],
        } = await c.query(
          "SELECT unallocated_cents FROM payment_balances WHERE id=$1",
          [key],
        );
        const available = new Map(
          balances.map((r) => [r.id, Number(r.balance_cents)]),
        );
        let remaining;
        try {
          remaining = checkAllocation(
            Number(payment.unallocated_cents),
            targets.map((t) => ({
              amount: t.amount,
              balance: available.get(t.id)!,
            })),
          );
        } catch (e) {
          throw new ConflictException((e as Error).message);
        }
        const entries = [];
        for (const t of targets)
          entries.push(
            (
              await c.query(
                `INSERT INTO payment_allocations(payment_id,milestone_id,amount_cents,author_id,reason)
        VALUES($1,$2,$3,$4,'到账核销') RETURNING *`,
                [key, t.id, t.amount, user.id],
              )
            ).rows[0],
          );
        await audit(c, user, "allocate", "payment", key, {
          entries: entries.map((a) => a.id),
          remaining,
        });
        return { entries, unallocated_cents: remaining };
      },
    );
  }
  @Post("allocations/:id/reverse") async reverse(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const {
        rows: [a],
      } = await c.query(
        "SELECT * FROM payment_allocations WHERE id=$1 AND reversal_of IS NULL",
        [id(key)],
      );
      if (!a) throw new NotFoundException("原核销记录不存在");
      await c.query("SELECT id FROM payments WHERE id=$1 FOR UPDATE", [
        a.payment_id,
      ]);
      await lockedNode(c, a.milestone_id);
      const r = (
        await c.query(
          `INSERT INTO payment_allocations(payment_id,milestone_id,amount_cents,reversal_of,author_id,reason)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(reversal_of) DO NOTHING RETURNING *`,
          [
            a.payment_id,
            a.milestone_id,
            -Number(a.amount_cents),
            key,
            user.id,
            field(b.reason, "冲销原因"),
          ],
        )
      ).rows[0];
      if (!r) throw new ConflictException("该核销已被冲销");
      await audit(c, user, "reverse", "allocation", r.id, {
        reversal_of: key,
        amount_cents: r.amount_cents,
        reason: r.reason,
      });
      return r;
    });
  }
}
