import { Headers } from "@nestjs/common";
import { ledgerWrite } from "./finance-access";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Param,
  Post,
  Req,
} from "@nestjs/common";

import { audit } from "../../common/access";
import { transaction } from "../../common/db";
import { field, Payload } from "../sales/inquiry";
import { settlementProfit } from "./ledger";

import { Request, write, amount, unsettled } from "./finance-access";
@Controller("finance")
export class CostsController {
  @Post("orders/:id/costs") async cost(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
    @Headers("idempotency-key") requestKey?: string,
  ) {
    write(user);
    return ledgerWrite(
      user,
      "finance.cost." + key,
      requestKey,
      b,
      async (c) => {
        await unsettled(c, key);
        if (!["digging", "transport", "service", "other"].includes(b.category))
          throw new BadRequestException("请选择费用归属");
        const gross = amount(b.gross_cents, 0),
          tax = amount(b.tax_bps, 0),
          deductible = amount(b.deductible_cents, 0);
        if (tax > 10000) throw new BadRequestException("税率无效");
        const denom = BigInt(10000 + tax);
        const taxCents =
          BigInt(gross) - (BigInt(gross) * 10000n + denom / 2n) / denom;
        if (BigInt(deductible) > taxCents)
          throw new BadRequestException("可抵扣税额超出含税费用的税额");
        const r = (
          await c.query(
            `INSERT INTO order_costs(order_id,category,gross_cents,tax_bps,deductible_cents,reference,reason,author_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [
              key,
              b.category,
              gross,
              tax,
              deductible,
              field(b.reference, "凭证号"),
              field(b.reason, "费用说明"),
              user.id,
            ],
          )
        ).rows[0];
        await audit(c, user, "cost", "order", key, {
          cost_id: r.id,
          gross_cents: gross,
          deductible_cents: deductible,
        });
        return r;
      },
    );
  }
  @Post("orders/:id/settle") async settle(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      await unsettled(c, key);
      if (
        (
          await c.query(
            "SELECT a.id FROM allocations a JOIN order_lines l ON l.id=a.order_line_id WHERE l.order_id=$1 AND a.quantity>0 AND NOT a.cost_confirmed LIMIT 1",
            [key],
          )
        ).rowCount
      )
        throw new ConflictException(
          "批次成本尚未确认，请在批次详情补录成本依据",
        );
      const pending = (
        await c.query(
          `SELECT EXISTS(SELECT 1 FROM quote_lines q JOIN orders o ON o.quote_id=q.quote_id WHERE o.id=$1 AND q.kind<>'tree'
          AND NOT EXISTS(SELECT 1 FROM order_costs oc WHERE oc.order_id=o.id AND oc.category=q.kind))
        OR EXISTS(SELECT 1 FROM allocations a JOIN order_lines ol ON ol.id=a.order_line_id WHERE ol.order_id=$1 AND a.shipped<a.quantity)
        OR EXISTS(SELECT 1 FROM shipment_lines sl JOIN shipments sh ON sh.id=sl.shipment_id WHERE sh.order_id=$1 AND sl.accepted IS NULL)
        OR EXISTS(SELECT 1 FROM delivery_issues di JOIN shipment_lines sl ON sl.id=di.shipment_line_id JOIN shipments sh ON sh.id=sl.shipment_id WHERE sh.order_id=$1 AND di.status='open') AS pending`,
          [key],
        )
      ).rows[0];
      if (pending.pending)
        throw new ConflictException(
          "请完成交付、关闭异常并补齐报价涉及的费用（无支出可登记零元凭证）",
        );
      const p = (
        await c.query("SELECT * FROM order_profits WHERE order_id=$1", [key])
      ).rows[0];
      const revenue = amount(b.net_revenue_cents, 0),
        stock = amount(Number(p.stock_cost_cents), 0),
        other = amount(Number(p.other_cost_cents), 0);
      const r = (
        await c.query(
          `INSERT INTO settlements(order_id,net_revenue_cents,stock_cost_cents,other_cost_cents,customer_confirmation,cost_confirmation,author_id)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [
            key,
            revenue,
            stock,
            other,
            field(b.customer_confirmation, "客户确认结算依据"),
            field(b.cost_confirmation, "财务全部直接成本确认依据"),
            user.id,
          ],
        )
      ).rows[0];
      const profit = settlementProfit(revenue, stock, other);
      await audit(c, user, "settle", "order", key, {
        settlement_id: r.id,
        profit_cents: profit,
      });
      return { ...r, settled_profit_cents: profit };
    });
  }
}
