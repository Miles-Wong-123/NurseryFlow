import { Button, Space, Tabs } from "antd";
import { EvidenceFiles } from "./evidence-files";
import { Link } from "react-router-dom";
import {
  cents,
  Editor,
  Grid,
  money,
  post,
  Row,
  Section,
  textColumn,
} from "../sales/forms";
import { kinds, labels } from "../sales/quote-form";
export const nodeState = (n: Row) =>
  n.balance_cents == 0
    ? "已收清"
    : n.overdue
      ? "已逾期"
      : n.due_soon
        ? "七日内到期"
        : n.triggered_at
          ? "已触发待收"
          : "尚未触发";
export const currency = (title: string, key: string) => ({
  title,
  render: (_: unknown, r: Row) => money(r[key]),
});
export function OrderDetail({
  order: o,
  write,
  edit,
}: {
  order: Row;
  write: boolean;
  edit: (e: Editor) => void;
}) {
  const recordCost = () => {
    const requestKey = crypto.randomUUID();
    edit({
      title: "归集订单直接费用",
      fields: [
        {
          name: "category",
          label: "费用归属",
          type: "select",
          options: labels({
            digging: "挖装",
            transport: "运输",
            service: "服务",
            other: "其他直接费用",
          }),
        },
        {
          name: "gross",
          label: "含税金额（元）",
          type: "number",
          precision: 2,
        },
        { name: "tax", label: "税率（%）", type: "number", precision: 2 },
        {
          name: "deductible",
          label: "可抵扣税额（元）",
          type: "number",
          precision: 2,
        },
        { name: "reference", label: "凭证号" },
        { name: "reason", label: "费用说明" },
      ],
      initial: { tax: 0, deductible: 0 },
      submit: (v) =>
        post(
          "/finance/orders/" + o.id + "/costs",
          {
            ...v,
            gross_cents: cents(v.gross),
            tax_bps: cents(v.tax),
            deductible_cents: cents(v.deductible),
          },
          "POST",
          requestKey,
        ),
    });
  };
  const settle = () =>
    edit({
      title: "确认最终结算",
      fields: [
        {
          name: "net",
          label: "双方确认的不含税结算收入（元）",
          type: "number",
          precision: 2,
        },
        { name: "customer_confirmation", label: "客户确认人及结算单号" },
        {
          name: "cost_confirmation",
          label: "财务全部直接成本确认依据",
          type: "area",
        },
      ],
      submit: (v) =>
        post("/finance/orders/" + o.id + "/settle", {
          ...v,
          net_revenue_cents: cents(v.net),
        }),
    });
  return (
    <>
      <Space wrap>
        <span>
          {o.customer_name} · {o.project_name}
        </span>
        <Link to={"/orders/" + o.id}>订单及批次分配</Link>
        <Link to={"/fulfillment/" + o.id}>交付详情</Link>
      </Space>
      <Tabs
        items={[
          {
            key: "nodes",
            label: "合同应收",
            children: (
              <>
                <Section title="付款节点">
                  <Grid
                    rows={o.nodes}
                    columns={[
                      textColumn("节点", "label"),
                      textColumn("到期日", "due_date"),
                      currency("合同应收", "amount_cents"),
                      currency("未收余额", "balance_cents"),
                      {
                        title: "状态",
                        render: (_: unknown, r: Row) => nodeState(r),
                      },
                      textColumn("触发凭证", "trigger_reference"),
                      {
                        title: "操作",
                        render: (_: unknown, r: Row) =>
                          write && (
                            <Space wrap>
                              {!r.triggered_at &&
                                r.trigger_condition === "manual" && (
                                  <Button
                                    onClick={() =>
                                      edit({
                                        title: "触发 " + r.label,
                                        fields: [
                                          {
                                            name: "reference",
                                            label: "已达触发条件的凭证",
                                          },
                                        ],
                                        submit: (v) =>
                                          post(
                                            "/finance/nodes/" +
                                              r.id +
                                              "/trigger",
                                            v,
                                          ),
                                      })
                                    }
                                  >
                                    触发节点
                                  </Button>
                                )}
                              <Button
                                onClick={() =>
                                  edit({
                                    title: "登记发票 · " + r.label,
                                    fields: [
                                      { name: "number", label: "发票号码" },
                                      {
                                        name: "issued_on",
                                        label: "开票日期",
                                        type: "date",
                                      },
                                      {
                                        name: "value",
                                        label: "开票金额（元）",
                                        type: "number",
                                        precision: 2,
                                      },
                                    ],
                                    submit: (v) =>
                                      post(
                                        "/finance/nodes/" + r.id + "/invoices",
                                        { ...v, amount_cents: cents(v.value) },
                                      ),
                                  })
                                }
                              >
                                开票登记
                              </Button>
                              <Button
                                onClick={() =>
                                  edit({
                                    title: "调整合同节点金额",
                                    fields: [
                                      {
                                        name: "delta",
                                        label: "调整额（元，减少填负数）",
                                        type: "number",
                                        min: -90071992547409,
                                        precision: 2,
                                      },
                                      { name: "reason", label: "合同调整依据" },
                                    ],
                                    submit: (v) =>
                                      post(
                                        "/finance/nodes/" + r.id + "/adjust",
                                        { ...v, delta_cents: cents(v.delta) },
                                      ),
                                  })
                                }
                              >
                                调整
                              </Button>
                            </Space>
                          ),
                      },
                    ]}
                  />
                </Section>
                <Section title="节点调整记录">
                  <Grid
                    rows={o.adjustments}
                    columns={[
                      textColumn("节点", "node"),
                      currency("调整额", "delta_cents"),
                      textColumn("原因", "reason"),
                    ]}
                  />
                </Section>
                <Section title="发票登记">
                  <Grid
                    rows={o.invoices}
                    columns={[
                      textColumn("发票号", "number"),
                      textColumn("节点", "node"),
                      textColumn("开票日期", "issued_on"),
                      currency("开票额", "amount_cents"),
                    ]}
                  />
                </Section>
              </>
            ),
          },
          {
            key: "payments",
            label: "收款流水",
            children: (
              <>
                <Section title="到账核销与冲销">
                  <Grid
                    rows={o.allocations}
                    columns={[
                      textColumn("银行流水", "reference"),
                      textColumn("到账日期", "received_on"),
                      currency("到账额", "received_cents"),
                      textColumn("节点", "node"),
                      currency("本次核销", "amount_cents"),
                      textColumn("说明", "reason"),
                      {
                        title: "操作",
                        render: (_: unknown, r: Row) =>
                          write &&
                          !r.reversal_of &&
                          !r.reversed && (
                            <Button
                              onClick={() =>
                                edit({
                                  title: "冲销原核销记录",
                                  fields: [
                                    {
                                      name: "reason",
                                      label: "冲销原因",
                                      type: "area",
                                    },
                                  ],
                                  submit: (v) =>
                                    post(
                                      "/finance/allocations/" +
                                        r.id +
                                        "/reverse",
                                      v,
                                    ),
                                })
                              }
                            >
                              冲销
                            </Button>
                          ),
                      },
                    ]}
                  />
                </Section>
                <EvidenceFiles
                  kind="receipt-proof"
                  orderId={o.id}
                  canWrite={write}
                />
              </>
            ),
          },
          {
            key: "profits",
            label: "成本与毛利",
            children: (
              <>
                <Section
                  title="毛利复盘"
                  actions={
                    !o.settlement &&
                    write &&
                    o.status !== "cancelled" && (
                      <>
                        <Button onClick={recordCost}>归集费用</Button>
                        <Button type="primary" onClick={settle}>
                          确认结算
                        </Button>
                      </>
                    )
                  }
                >
                  <p>
                    预计毛利 {money(o.estimated_profit_cents)}　当前毛利{" "}
                    {o.pending_stock_batches
                      ? "批次成本待确认"
                      : money(o.current_profit_cents)}
                    　结算毛利 {money(o.settled_profit_cents)}
                  </p>
                  <p>
                    已确认不含税收入 {money(o.current_revenue_cents)}
                    　实发苗木成本 {money(
                      o.stock_cost_cents,
                    )}　订单直接费用 {money(o.other_cost_cents)}
                  </p>
                  {!o.settlement && (
                    <p>
                      成本归集待财务确认
                      {o.pending_stock_batches > 0 &&
                        " · " +
                          o.pending_stock_batches +
                          " 个实发批次缺少成本确认"}
                      {o.pending_cost_categories.length > 0
                        ? " · 待归集 " +
                          o.pending_cost_categories
                            .map((v: string) => kinds[v])
                            .join("、")
                        : ""}
                    </p>
                  )}
                  {o.settlement && (
                    <p>
                      结算收入 {money(o.settlement.net_revenue_cents)}　客户依据{" "}
                      {o.settlement.customer_confirmation}　财务依据{" "}
                      {o.settlement.cost_confirmation}
                    </p>
                  )}
                </Section>
                <Section title="实发批次成本">
                  <Grid
                    rows={o.stock_costs.map((r: Row, i: number) => ({
                      ...r,
                      id: i + 1,
                    }))}
                    columns={[
                      {
                        title: "批次",
                        render: (_: unknown, r: Row) => (
                          <Link to={"/inventory/" + r.batch_id}>{r.code}</Link>
                        ),
                      },
                      textColumn("树种", "species"),
                      textColumn("实发（株）", "shipped"),
                      {
                        title: "单位成本",
                        render: (_: unknown, r: Row) =>
                          r.cost_confirmed
                            ? money(r.unit_cost_cents)
                            : "待确认",
                      },
                      {
                        title: "实发成本",
                        render: (_: unknown, r: Row) =>
                          r.cost_confirmed ? money(r.cost_cents) : "待确认",
                      },
                    ]}
                  />
                </Section>
                <Section title="订单直接费用">
                  <Grid
                    rows={o.costs}
                    columns={[
                      {
                        title: "类别",
                        render: (_: unknown, r: Row) => kinds[r.category],
                      },
                      currency("含税金额", "gross_cents"),
                      {
                        title: "税率",
                        render: (_: unknown, r: Row) => r.tax_bps / 100 + "%",
                      },
                      currency("可抵扣税额", "deductible_cents"),
                      textColumn("凭证号", "reference"),
                      textColumn("说明", "reason"),
                    ]}
                  />
                </Section>
                <EvidenceFiles
                  kind="cost-proof"
                  orderId={o.id}
                  canWrite={write}
                />
              </>
            ),
          },
          {
            key: "evidence",
            label: "验收凭证",
            children: (
              <Section title="逐车验收依据">
                <Grid
                  rows={o.shipments.map((s: Row) => ({
                    ...s,
                    id: s.shipment_line_id,
                  }))}
                  columns={[
                    textColumn("车次", "code"),
                    textColumn("出圃日", "ship_date"),
                    textColumn("实发（株）", "quantity"),
                    textColumn("签收（株）", "received"),
                    textColumn("合格（株）", "accepted"),
                    textColumn("验收日期", "accepted_on"),
                    {
                      title: "凭证",
                      render: (_: unknown, r: Row) => (
                        <Space>
                          {r.receipt_proof && (
                            <a
                              href={
                                "/api/v1/attachments/" +
                                r.receipt_proof +
                                "/download"
                              }
                            >
                              签收凭证
                            </a>
                          )}
                          {r.acceptance_proof && (
                            <a
                              href={
                                "/api/v1/attachments/" +
                                r.acceptance_proof +
                                "/download"
                              }
                            >
                              验收凭证
                            </a>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </Section>
            ),
          },
        ]}
      />
    </>
  );
}
