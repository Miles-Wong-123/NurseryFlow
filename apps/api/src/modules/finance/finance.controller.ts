import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
} from "@nestjs/common";

import { audit } from "../../common/access";
import { db, transaction } from "../../common/db";
import { day, field, id, Payload } from "../sales/inquiry";

import { Request, read, write, amount, lockedNode } from "./finance-access";
@Controller("finance")
export class FinanceController {
  @Get() async overview(@Req() { user }: Request) {
    read(user);
    const [orders, nodes, payments, customers] = await Promise.all([
      db.query(`SELECT o.id,o.code,o.project_id,p.code AS project_code,p.name AS project_name,p.customer_id,c.name AS customer_name,o.status,
        f.*,coalesce(n.outstanding,0) AS outstanding_cents,coalesce(n.due,0) AS due_cents,coalesce(n.overdue,0) AS overdue_cents
        FROM orders o JOIN projects p ON p.id=o.project_id JOIN customers c ON c.id=p.customer_id JOIN order_profits f ON f.order_id=o.id
        LEFT JOIN (SELECT order_id,sum(balance_cents) AS outstanding,sum(balance_cents) FILTER(WHERE triggered_at IS NOT NULL) AS due,
          sum(balance_cents) FILTER(WHERE overdue) AS overdue FROM finance_node_balances GROUP BY order_id) n ON n.order_id=o.id ORDER BY o.created_at DESC`),
      db.query(
        `SELECT n.*,o.code,p.customer_id,p.name AS project_name FROM finance_node_balances n JOIN orders o ON o.id=n.order_id JOIN projects p ON p.id=o.project_id ORDER BY n.due_date,o.code`,
      ),
      db.query(
        "SELECT b.*,c.name AS customer_name FROM payment_balances b JOIN customers c ON c.id=b.customer_id ORDER BY received_on DESC,reference",
      ),
      db.query("SELECT id,code,name FROM customers ORDER BY name"),
    ]);
    return {
      orders: orders.rows,
      nodes: nodes.rows,
      payments: payments.rows,
      customers: customers.rows,
    };
  }
  @Get("orders/:id") async detail(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    read(user);
    const {
      rows: [o],
    } = await db.query(
      `SELECT o.id,o.code,o.status,o.project_id,p.name AS project_name,c.name AS customer_name,f.*
      FROM orders o JOIN projects p ON o.project_id=p.id JOIN customers c ON c.id=p.customer_id JOIN order_profits f ON f.order_id=o.id WHERE o.id=$1`,
      [id(key)],
    );
    if (!o) throw new NotFoundException("订单不存在");
    const rows = async (sql: string) => (await db.query(sql, [key])).rows;
    const [
      nodes,
      invoices,
      allocations,
      costs,
      settlements,
      shipments,
      adjustments,
      expectedCosts,
      stockCosts,
    ] = await Promise.all([
      rows(
        "SELECT * FROM finance_node_balances WHERE order_id=$1 ORDER BY due_date",
      ),
      rows(
        "SELECT i.*,m.name AS node FROM invoices i JOIN milestones m ON m.id=i.milestone_id WHERE i.order_id=$1 ORDER BY issued_on DESC",
      ),
      rows(`SELECT a.*,p.reference,p.received_on,p.amount_cents AS received_cents,m.name AS node,
        EXISTS(SELECT 1 FROM payment_allocations r WHERE r.reversal_of=a.id) AS reversed FROM payment_allocations a JOIN milestones m ON m.id=a.milestone_id JOIN payments p ON p.id=a.payment_id WHERE m.order_id=$1 ORDER BY a.created_at DESC`),
      rows(
        "SELECT * FROM order_costs WHERE order_id=$1 ORDER BY created_at DESC",
      ),
      rows("SELECT * FROM settlements WHERE order_id=$1"),
      rows(`SELECT s.id AS shipment_id,s.code,s.ship_date,sl.id AS shipment_line_id,sl.quantity,sl.received,sl.accepted,sl.accepted_on,sl.acceptance_proof,sl.receipt_proof
         FROM shipments s JOIN shipment_lines sl ON sl.shipment_id=s.id WHERE s.order_id=$1 ORDER BY ship_date,code`),
      rows(
        "SELECT a.*,m.name AS node FROM milestone_adjustments a JOIN milestones m ON m.id=a.milestone_id WHERE m.order_id=$1 ORDER BY a.created_at DESC",
      ),
      rows(`SELECT DISTINCT q.kind AS category FROM quote_lines q JOIN orders o ON o.quote_id=q.quote_id
        WHERE o.id=$1 AND q.kind<>'tree' AND NOT EXISTS(SELECT 1 FROM order_costs c WHERE c.order_id=o.id AND c.category=q.kind)`),
      rows(`SELECT b.id AS batch_id,b.code,b.species,a.shipped,a.cost_confirmed,a.unit_cost_cents,a.shipped*a.unit_cost_cents AS cost_cents FROM allocations a
        JOIN batches b ON b.id=a.batch_id JOIN order_lines l ON l.id=a.order_line_id WHERE l.order_id=$1 ORDER BY b.code`),
    ]);
    return {
      ...o,
      nodes,
      invoices,
      allocations,
      costs,
      settlement: settlements[0] ?? null,
      shipments,
      adjustments,
      stock_costs: stockCosts,
      pending_cost_categories: settlements.length
        ? []
        : expectedCosts.map((r) => r.category),
    };
  }
  @Post("nodes/:id/trigger") async trigger(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const n = await lockedNode(c, key);
      if (n.triggered_at) throw new ConflictException("节点已触发");
      if (n.trigger_condition !== "manual")
        throw new ConflictException("该节点由签约或实际验收触发");
      const reference = field(b.reference, "合同约定的触发凭证");
      const r = (
        await c.query(
          "UPDATE milestones SET triggered_at=clock_timestamp(),trigger_reference=$2 WHERE id=$1 RETURNING *",
          [key, reference],
        )
      ).rows[0];
      await audit(c, user, "trigger", "milestone", key, { reference });
      return r;
    });
  }
  @Post("nodes/:id/adjust") async adjust(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const n = await lockedNode(c, key);
      const delta = amount(b.delta_cents, -Number.MAX_SAFE_INTEGER);
      if (
        !delta ||
        Number(n.balance_cents) + delta < 0 ||
        !Number.isSafeInteger(Number(n.amount_cents) + delta)
      )
        throw new BadRequestException(
          "调整后应收不得低于已核销额或超过金额范围",
        );
      const r = (
        await c.query(
          "INSERT INTO milestone_adjustments(milestone_id,delta_cents,reason,author_id) VALUES($1,$2,$3,$4) RETURNING *",
          [key, delta, field(b.reason, "调整依据"), user.id],
        )
      ).rows[0];
      await audit(c, user, "adjust", "milestone", key, r);
      return r;
    });
  }
  @Post("nodes/:id/invoices") async invoice(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const n = await lockedNode(c, key);
      const r = (
        await c.query(
          `INSERT INTO invoices(order_id,milestone_id,number,issued_on,amount_cents,author_id) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(number) DO NOTHING RETURNING *`,
          [
            n.order_id,
            key,
            field(b.number, "发票号码"),
            day(b.issued_on),
            amount(b.amount_cents),
            user.id,
          ],
        )
      ).rows[0];
      if (!r) throw new ConflictException("发票号码已登记");
      await audit(c, user, "register", "invoice", r.id, {
        order_id: n.order_id,
        amount_cents: r.amount_cents,
      });
      return r;
    });
  }
}
export { PaymentController } from "./payments.controller";
export { CostsController } from "./costs.controller";
