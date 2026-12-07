import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Put,
  Req,
} from "@nestjs/common";
import { audit } from "../../common/access";
import type { PoolClient } from "pg";
import { transaction } from "../../common/db";
import { budgetInputs, compareBudget } from "./budget";
import { inquiry, project, Request, write } from "./sales-access";

async function currentBudget(c: PoolClient, lineId: string) {
  // Compiling the nested stock views costs more than executing this single-inquiry query.
  await c.query("SET LOCAL jit = off");
  const { rows } = await c.query(
    `WITH held AS (
       SELECT batch_id, sum(quantity) AS own_hold FROM reservations
       WHERE inquiry_line_id=$1 AND status='active' AND expires_at>clock_timestamp() GROUP BY batch_id
     ), stock AS (
       SELECT b.code,b.batch_id,b.unit_cost_cents,b.cost_confirmed,b.substitute,
         b.available,
         greatest(0,least(h.own_hold,b.qualified-b.locked-b.reserved+h.own_hold)) AS held
       FROM eligible_inquiry_batches b
       LEFT JOIN held h USING(batch_id)
       WHERE b.inquiry_line_id=$1 AND (b.available>0 OR h.own_hold>0)
     )
     SELECT s.quantity,s.reserved_quantity,s.allocated_quantity,s.available,s.gap,
       q.inputs,q.updated_at,
       coalesce((SELECT jsonb_agg(to_jsonb(stock) ORDER BY substitute,available DESC,code) FROM stock),'[]') AS batches
     FROM inquiry_supply s LEFT JOIN inquiry_budgets q USING(inquiry_line_id)
     WHERE s.inquiry_line_id=$1`,
    [lineId],
  );
  if (!rows[0]) throw new BadRequestException("请先补全并确认询价行");
  const row = rows[0],
    inputs = budgetInputs(row.inputs ?? {});
  const comparison = compareBudget(
    {
      quantity: Number(row.quantity),
      reserved_quantity: Number(row.reserved_quantity),
      allocated_quantity: Number(row.allocated_quantity),
      available: Number(row.available),
      gap: Number(row.gap),
    },
    row.batches,
    inputs,
  );
  return { inputs, comparison, updated_at: row.updated_at };
}

@Controller("sales/inquiries")
export class BudgetController {
  @Get(":id/budget")
  async load(@Req() { user }: Request, @Param("id") key: string) {
    return transaction(async (c) => {
      const line = await inquiry(c, user, key);
      if (!line.confirmed)
        throw new BadRequestException("请先补全并确认询价行");
      return currentBudget(c, key);
    });
  }
  @Put(":id/budget")
  async save(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() raw: Record<string, unknown>,
  ) {
    write(user);
    const inputs = budgetInputs(raw);
    if (inputs.sale_unit_cents == null)
      throw new BadRequestException("请填写除税苗木单价");
    return transaction(async (c) => {
      const line = await inquiry(c, user, key);
      await project(c, user, line.project_id, true);
      if (!line.confirmed)
        throw new BadRequestException("请先补全并确认询价行");
      await c.query(
        `INSERT INTO inquiry_budgets(inquiry_line_id,inputs) VALUES($1,$2)
        ON CONFLICT(inquiry_line_id) DO UPDATE SET inputs=excluded.inputs,updated_at=clock_timestamp()`,
        [key, inputs],
      );
      const result = await currentBudget(c, key);
      await audit(c, user, "budget.save", "inquiry", key);
      return result;
    });
  }
}
