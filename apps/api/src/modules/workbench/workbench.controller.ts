import { Controller, Get, Req } from "@nestjs/common";
import type { Request } from "express";
import type {
  User,
  Overview,
  SummaryMetric,
  WorkItem,
} from "@nurseryflow/contracts";
import { projectProfits } from "./project-profit";
import { db } from "../../common/db";

type ActorRequest = Request & { user: User };
type WorkQuery = {
  count: string;
  rows: string;
  label: string;
  unit: string;
  href: string;
  listOnly?: boolean;
  category: string;
  values?: unknown[];
};
const today = "(now() AT TIME ZONE 'Asia/Shanghai')::date";

@Controller("workbench")
export class WorkbenchController {
  @Get("overview")
  async overview(@Req() request: ActorRequest): Promise<Overview> {
    const user = request.user;
    const mine = user.role === "sales";
    const scope = mine ? "p.owner_id = $1" : "true";
    const values = mine ? [user.id] : [];
    const metrics: SummaryMetric[] = [];
    const tasks: WorkItem[] = [];
    const sections: WorkQuery[] = [];
    if (["admin", "sales", "boss"].includes(user.role)) {
      sections.push(
        {
          count:
            "SELECT count(*) FROM inquiry_supply s JOIN projects p ON p.id=s.project_id WHERE s.quantity>s.allocated_quantity AND " +
            scope,
          rows:
            "SELECT p.id,p.name AS title,p.code AS detail FROM projects p WHERE " +
            scope +
            " AND p.next_follow_up <= " +
            today +
            " ORDER BY p.next_follow_up,p.code LIMIT 8",
          label: "有效询价行",
          unit: "行",
          href: "/sales",
          category: "待跟进",
          values,
        },
        {
          count:
            "SELECT COALESCE(sum(s.gap),0) AS count FROM inquiry_supply s JOIN projects p ON p.id=s.project_id WHERE " +
            scope,
          rows:
            "SELECT p.id,i.species AS title,concat(p.code,' · 缺 ',s.gap,' 株') AS detail FROM inquiry_supply s JOIN projects p ON p.id=s.project_id JOIN inquiry_lines i ON i.id=s.inquiry_line_id WHERE " +
            scope +
            " AND s.gap>0 ORDER BY s.gap DESC LIMIT 8",
          label: "配苗缺口",
          unit: "株",
          href: "/sales",
          category: "库存不足",
          values,
        },
        {
          count:
            "SELECT count(*) FROM quotes q JOIN projects p ON p.id=q.project_id WHERE q.status='pending' AND " +
            scope,
          rows:
            "SELECT p.id,q.code AS title,p.name AS detail FROM quotes q JOIN projects p ON p.id=q.project_id WHERE q.status='pending' AND " +
            scope +
            " ORDER BY q.created_at LIMIT 8",
          label: "待审报价",
          unit: "份",
          href: "/sales",
          category: "报价审批",
          values,
        },
      );
    }
    if (["admin", "boss", "sales"].includes(user.role)) {
      const expiration =
        "r.status='active' AND r.expires_at>clock_timestamp() AND r.expires_at<=clock_timestamp()+interval '1 day' AND " +
        scope;
      const from =
        " FROM reservations r JOIN inquiry_lines i ON i.id=r.inquiry_line_id JOIN projects p ON p.id=i.project_id JOIN batches b ON b.id=r.batch_id WHERE " +
        expiration;
      sections.push({
        count: "SELECT count(*)" + from,
        rows:
          "SELECT r.id,concat(b.code,' · ',r.quantity,' 株') AS title,p.code AS detail" +
          from +
          " ORDER BY r.expires_at LIMIT 8",
        label: "预留即将到期",
        unit: "笔",
        href: "/orders",
        category: "预留到期",
        listOnly: true,
        values,
      });
    }
    if (user.role !== "finance") {
      const week =
        "date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date";
      const from = ` FROM order_lines l JOIN orders o ON o.id=l.order_id JOIN projects p ON p.id=o.project_id
        WHERE o.status<>'cancelled' AND l.quantity>0 AND l.planned_arrival_on>=${week} AND l.planned_arrival_on<${week}+7 AND ${scope}`;
      sections.push({
        count: "SELECT count(DISTINCT o.id)" + from,
        rows:
          "SELECT o.id,o.code AS title,concat(p.name,' · ',string_agg(DISTINCT l.planned_arrival_on::text,' / ' ORDER BY l.planned_arrival_on::text)) AS detail" +
          from +
          " GROUP BY o.id,p.name ORDER BY min(l.planned_arrival_on),o.code LIMIT 8",
        label: "本周交付订单",
        unit: "单",
        href: user.role === "nursery" ? "/fulfillment" : "/orders",
        category: "本周交付",
        values,
      });
    }
    if (["admin", "nursery", "boss"].includes(user.role)) {
      sections.push(
        {
          count:
            "SELECT count(*) FROM inventory_available WHERE NOT measurement_valid OR shortfall>0",
          rows: "SELECT id,concat(code,' · ',species) AS title,plot_name AS detail FROM inventory_available WHERE NOT measurement_valid OR shortfall>0 ORDER BY code LIMIT 8",
          label: "待复核批次",
          unit: "批",
          href: "/inventory",
          category: "现场复核",
        },
        {
          count: "SELECT count(*) FROM delivery_issues WHERE status='open'",
          rows: "SELECT s.order_id AS id,s.code AS title,concat(d.responsible,' · ',d.quantity,' 株') AS detail FROM delivery_issues d JOIN shipment_lines l ON l.id=d.shipment_line_id JOIN shipments s ON s.id=l.shipment_id WHERE d.status='open' ORDER BY d.due_date LIMIT 8",
          label: "交付异常",
          unit: "项",
          href: "/fulfillment",
          category: "异常处理",
        },
      );
    }
    if (["admin", "boss", "finance"].includes(user.role)) {
      sections.push({
        count:
          "SELECT coalesce(sum(balance_cents),0)/100.0 AS count FROM finance_node_balances WHERE overdue",
        rows: "SELECT n.order_id AS id,o.code AS title,concat(n.label,' · ',n.due_date) AS detail FROM finance_node_balances n JOIN orders o ON o.id=n.order_id WHERE n.overdue OR n.due_soon ORDER BY n.due_date LIMIT 8",
        label: "逾期应收",
        unit: "元",
        href: "/finance",
        category: "回款提醒",
      });
    }
    for (const section of sections) {
      const count = await db.query(section.count, section.values);
      const rows = await db.query(section.rows, section.values);
      metrics.push({
        label: section.label,
        value: Number(count.rows[0].count),
        unit: section.unit,
        href: section.href,
      });
      tasks.push(
        ...rows.rows.map((r) => ({
          id: r.id,
          title: r.title,
          detail: r.detail,
          category: section.category,
          href: section.listOnly ? section.href : section.href + "/" + r.id,
        })),
      );
    }
    return ["admin", "boss", "finance"].includes(user.role)
      ? { metrics, tasks, projects: await projectProfits() }
      : { metrics, tasks };
  }
}
