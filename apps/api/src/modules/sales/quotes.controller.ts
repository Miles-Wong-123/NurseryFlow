import { renderPublicQuote, publicQuoteLines } from "./public-quote";
import type { PublicQuoteV1 } from "@nurseryflow/contracts";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";

import { audit, requireRole } from "../../common/access";
import { db, transaction } from "../../common/db";
import { dataFields, day, field, id, Payload } from "./inquiry";
import { quoteCapExceptions, type QuotedCap } from "./budget";
import { priceLine, pricingExceptions } from "./pricing";

import { Request, write, read, project, quote, count } from "./sales-access";
@Controller("sales")
export class QuotesController {
  @Get("rules") async rules(@Req() { user }: Request) {
    read(user);
    return (await db.query("SELECT * FROM pricing_rules")).rows[0];
  }
  @Patch("rules") async configure(
    @Req() { user }: Request,
    @Body() b: Payload,
  ) {
    requireRole(user, "admin");
    return transaction(async (c) => {
      const r = (
        await c.query(
          "UPDATE pricing_rules SET margin_bps=$1,term_days=$2,floor_cents=$3 RETURNING *",
          [
            count(b.margin_bps, "毛利率", 0, 10000),
            count(b.term_days, "账期", 0, 3650),
            count(b.floor_cents, "底价"),
          ],
        )
      ).rows[0];
      await audit(c, user, "configure", "quote-rules", "global", r);
      return r;
    });
  }
  @Post("projects/:id/quotes") async createQuote(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 500)
      throw new BadRequestException("请填写 1 至 500 条报价明细");
    return transaction(async (c) => {
      const p = await project(c, user, key, true);
      const rule = (
        await c.query(
          "SELECT margin_bps,term_days,floor_cents FROM pricing_rules",
        )
      ).rows[0];
      const lines = [];
      const caps: QuotedCap[] = [];
      let extraGrossCents = 0;
      let total = 0,
        net = 0,
        cost = 0,
        belowFloor = false;
      const selected = new Set<string>();
      for (const item of b.lines as Payload[]) {
        if (
          !item ||
          !["tree", "digging", "transport", "service"].includes(item.kind)
        )
          throw new BadRequestException("未知报价行类型");
        let description: string,
          quantity: number,
          spec: Payload = {},
          lineId: string | null = null;
        const unitPrice = count(item.unit_price_cents, "含税单价");
        if (item.kind === "tree") {
          lineId = id(item.inquiry_line_id);
          if (selected.has(lineId))
            throw new BadRequestException("每条需求只能报价一次");
          selected.add(lineId);
          const {
            rows: [row],
          } = await c.query(
            `SELECT i.*, b.inputs->'delivered_cap_unit_cents' AS delivered_cap_unit_cents FROM inquiry_lines i
               LEFT JOIN inquiry_budgets b ON b.inquiry_line_id=i.id
               WHERE i.id=$1 AND i.project_id=$2 AND i.confirmed`,
            [lineId, key],
          );
          if (!row) throw new BadRequestException("需求尚未确认或不属于本项目");
          description = row.species;
          quantity =
            item.quantity == null
              ? row.quantity
              : count(item.quantity, "本次报价株数", 1, row.quantity);
          spec = Object.fromEntries(dataFields.map((k) => [k, row[k]]));
          if (row.delivered_cap_unit_cents != null) {
            caps.push({
              inquiry_line_id: lineId,
              quantity,
              quoted_unit_cents: unitPrice,
              delivered_cap_unit_cents: row.delivered_cap_unit_cents,
            });
          }
          belowFloor ||= unitPrice < Number(rule.floor_cents);
        } else {
          description = field(item.description, "费用项目");
          quantity = count(item.quantity, "数量", 1, 2147483647);
        }
        const tax = count(item.tax_bps, "税率", 0, 10000);
        let values;
        try {
          values = priceLine(
            quantity,
            unitPrice,
            tax,
            count(item.unit_cost_cents, "预计直接成本"),
          );
        } catch (e) {
          throw new BadRequestException((e as Error).message);
        }
        total = count(total + values.total_cents, "总额");
        if (item.kind !== "tree") extraGrossCents += values.total_cents;
        net = count(net + values.net_cents, "不含税收入");
        cost = count(cost + values.estimated_cost_cents, "预计成本");
        lines.push({
          kind: item.kind,
          description,
          quantity,
          spec,
          lineId,
          unitPrice,
          tax,
          ...values,
          costBasis: field(item.cost_basis, "成本依据"),
        });
      }
      if (!selected.size) throw new BadRequestException("至少选择一条苗木需求");
      const term = count(b.term_days, "账期", 0, 3650),
        validUntil = day(b.valid_until);
      const exceptions = [
        ...pricingExceptions(net, cost, belowFloor, term, rule),
        ...quoteCapExceptions(caps, selected.size, extraGrossCents),
      ];
      const snapshot = caps.length
        ? { ...rule, delivered_caps: caps, extra_gross_cents: extraGrossCents }
        : rule;
      const {
        rows: [q],
      } = await c.query(
        `INSERT INTO quotes(project_id,version,status,customer_name,project_name,delivery_location,valid_until,terms,
        service_scope,term_days,total_cents,net_cents,estimated_cost_cents,rule_snapshot,exceptions,author_id)
        SELECT $1,coalesce(max(version),0)+1,'draft',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14 FROM quotes WHERE project_id=$1 RETURNING *`,
        [
          key,
          p.customer_name,
          p.name,
          p.delivery_location,
          validUntil,
          field(b.terms, "付款及交付条款"),
          field(b.service_scope, "服务范围"),
          term,
          total,
          net,
          cost,
          snapshot,
          exceptions,
          user.id,
        ],
      );
      for (const [index, l] of lines.entries())
        await c.query(
          `INSERT INTO quote_lines(quote_id,position,inquiry_line_id,kind,description,spec,quantity,
        unit_price_cents,tax_bps,total_cents,net_cents,estimated_cost_cents,cost_basis) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            q.id,
            index + 1,
            l.lineId,
            l.kind,
            l.description,
            l.spec,
            l.quantity,
            l.unitPrice,
            l.tax,
            l.total_cents,
            l.net_cents,
            l.estimated_cost_cents,
            l.costBasis,
          ],
        );
      await audit(c, user, "create", "quote", q.id, {
        version: q.version,
        total_cents: total,
      });
      return q;
    });
  }
  @Get("quotes/:id") async quotation(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    const q = await quote(db, user, key);
    return {
      ...q,
      lines: (
        await db.query(
          "SELECT * FROM quote_lines WHERE quote_id=$1 ORDER BY position",
          [key],
        )
      ).rows,
    };
  }
  @Post("quotes/:id/submit") async submit(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    write(user);
    return transaction(async (c) => {
      const q = await quote(c, user, key, true);
      if (q.status !== "draft") throw new ConflictException("仅草稿可提交");
      const status = q.exceptions.length ? "pending" : "approved";
      const r = (
        await c.query(
          "UPDATE quotes SET status=$2,submitted_by=$3 WHERE id=$1 RETURNING *",
          [key, status, user.id],
        )
      ).rows[0];
      await audit(c, user, "submit", "quote", key, {
        status,
        exceptions: q.exceptions,
      });
      return r;
    });
  }
  @Post("quotes/:id/approval") async approve(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    requireRole(user, "admin", "boss");
    return transaction(async (c) => {
      const q = await quote(c, user, key, true);
      if (q.status !== "pending" || q.submitted_by === user.id)
        throw new ConflictException("仅其他审批人可审批待审报价");
      if (typeof b.approve !== "boolean")
        throw new BadRequestException("请选择审批结果");
      const note = field(b.note, "审批意见"),
        status = b.approve ? "approved" : "rejected";
      const r = (
        await c.query(
          "UPDATE quotes SET status=$2,approved_by=$3,approved_at=clock_timestamp(),approval_note=$4 WHERE id=$1 RETURNING *",
          [key, status, user.id, note],
        )
      ).rows[0];
      await audit(c, user, "approval", "quote", key, {
        status,
        note,
        rules: q.rule_snapshot,
        exceptions: q.exceptions,
      });
      return r;
    });
  }
  @Post("quotes/:id/publish") async publish(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    write(user);
    return transaction(async (c) => {
      const q = await quote(c, user, key, true);
      if (q.status !== "approved")
        throw new ConflictException("报价须先通过审批");
      const {
        rows: [r],
      } = await c.query(
        `UPDATE quotes SET status='published',published_at=clock_timestamp() WHERE id=$1
        AND valid_until>=timezone('Asia/Shanghai',clock_timestamp())::date RETURNING *`,
        [key],
      );
      if (!r) throw new ConflictException("有效期已过，请建立新版本");
      await audit(c, user, "publish", "quote", key, { version: q.version });
      return r;
    });
  }
  @Get("quotes/:id/print")
  @Header("Content-Type", "text/html; charset=utf-8")
  @Header("Cache-Control", "private, no-store")
  async print(@Req() { user }: Request, @Param("id") key: string) {
    read(user);
    const {
      rows: [q],
    } = await db.query<Omit<PublicQuoteV1, "lines">>(
      `SELECT q.code,q.version,q.customer_name,q.project_name,q.delivery_location,q.valid_until,q.terms,q.service_scope,
      q.term_days,q.total_cents,q.net_cents FROM quotes q JOIN projects p ON p.id=q.project_id
      WHERE q.id=$1 AND q.status='published' AND ($2<>'sales' OR p.owner_id=$3)`,
      [id(key), user.role, user.id],
    );
    if (!q) throw new NotFoundException("无可打印的发布版");
    return renderPublicQuote({ ...q, lines: await publicQuoteLines(key) });
  }
}
