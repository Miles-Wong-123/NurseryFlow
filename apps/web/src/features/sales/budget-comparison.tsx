import { useState } from "react";
import { Alert, Button, Select, Space, Spin, Table, Tag } from "antd";
import { api, type User } from "../../app/api";
import {
  cents,
  EditorModal,
  Field,
  money,
  post,
  Row,
  Section,
  useRecord,
} from "./forms";
import { basisNames } from "./quote-form";

const currencyField = (
  name: string,
  label: string,
  optional = true,
): Field => ({ name, label, type: "number", precision: 2, optional });
const fields: Field[] = [
  currencyField("sale_unit_cents", "除税苗木售价（元/株，含起挖装车）", false),
  currencyField("dig_load_unit_cents", "自有苗起挖装车成本（除税元/株）"),
  currencyField("own_freight_revenue_cents", "自供方案 · 对客运费（除税元）"),
  currencyField("own_freight_cost_cents", "自供方案 · 运输成本（除税元）"),
  {
    name: "outside_quantity",
    label: "供应商同规格可报量（株）",
    type: "number",
    optional: true,
  },
  currencyField("outside_unit_cents", "外采到圃成本（除税元/株）"),
  {
    name: "outside_confirmed",
    label: "供应商规格、品质和交期",
    type: "select",
    options: [
      { value: "pending", label: "待确认" },
      { value: "confirmed", label: "已确认" },
    ],
  },
  currencyField("full_freight_revenue_cents", "配齐方案 · 对客运费（除税元）"),
  currencyField("full_freight_cost_cents", "配齐方案 · 运输成本（除税元）"),
  currencyField("delivered_cap_unit_cents", "采购限价（含税到场元/株）"),
];
const amount = (v: unknown) => (v == null ? "待确认" : money(v));

function LineBudget({ line, user }: { line: Row; user: User }) {
  const path = "/sales/inquiries/" + line.id + "/budget";
  const {
    data: loaded,
    loading,
    error,
    reload,
  } = useRecord(() => api<Row>(path), path);
  const [saved, setSaved] = useState<Row>();
  const data = saved ?? loaded;
  const refresh = () => {
    setSaved(undefined);
    reload();
  };
  const [editing, setEditing] = useState(false);
  const canWrite = user.role === "admin" || user.role === "sales";
  const comparison = data?.comparison;
  const input = data?.inputs;
  const monetaryFields = fields.filter((f) => f.name.endsWith("_cents"));
  const own = comparison?.own;
  const full = comparison?.full;
  const displayRows = [
    ["预算株数", "quantity"],
    ["苗木款", "plants_cents"],
    ["对客运费", "freight_revenue_cents"],
    ["除税预算合计", "revenue_cents"],
    ["含运费折合单价（元/株）", "delivered_unit_cents"],
    ["自有苗批次成本", "stocks_cost_cents"],
    ["自有苗挖装成本", "digging_cents"],
    ["外采到圃成本", "outside_cost_cents"],
    ["运输成本", "freight_cost_cents"],
    ["直接成本合计", "cost_cents"],
    ["预计毛利", "profit_cents"],
  ].map(([label, field]) => ({
    id: field,
    label,
    own: own?.[field],
    full: full?.[field],
  }));
  return (
    <Section
      title="供货预算比较"
      actions={
        <>
          <Button onClick={refresh} loading={loading}>
            刷新库存与预算
          </Button>
          {canWrite && (
            <Button
              type="primary"
              disabled={!data || loading || !!error}
              onClick={() => setEditing(true)}
            >
              填写预算参数
            </Button>
          )}
        </>
      }
    >
      {error && <Alert type="error" message={error} showIcon />}
      {loading ? (
        <Spin />
      ) : (
        !error &&
        comparison && (
          <>
            <p>
              需求 {comparison.requested_quantity} 株 · 已转订单{" "}
              {comparison.allocated_quantity} 株 · 自有可供{" "}
              {comparison.own_quantity} 株（含本询价预留{" "}
              {comparison.reserved_quantity} 株） · 供货缺口 {comparison.gap} 株
            </p>
            <Space wrap>
              {comparison.allocations.map((a: Row) => (
                <Tag key={a.batch_id}>
                  {a.code} · {a.quantity} 株
                  {a.cost_confirmed ? "" : " · 成本待确认"}
                </Tag>
              ))}
            </Space>
            {comparison.gap > 0 && (
              <p>
                {full
                  ? comparison.full_conditional
                    ? "配齐预算以供应商确认同规格苗的品质和交期为条件。"
                    : "供应商已确认同规格苗的品质和交期。"
                  : "现有外采报量仍缺 " +
                    comparison.uncovered_quantity +
                    " 株，尚无法形成配齐预算。"}
              </p>
            )}
            {!data.updated_at && (
              <p>
                填写除税苗价和各方案运费后可查看预算。自提免运填 0
                元，待确认费用留空。
              </p>
            )}
            {data.updated_at && (
              <p>
                除税苗价（含起挖装车） {amount(input.sale_unit_cents)}/株
                {input.outside_quantity > 0 && (
                  <>
                    {" "}
                    · 外采报量 {input.outside_quantity} 株 · 到圃单价{" "}
                    {amount(input.outside_unit_cents)}/株
                  </>
                )}
              </p>
            )}
            {comparison.cap_status && (
              <Alert
                type={
                  comparison.cap_status === "exceeds_lower_bound"
                    ? "warning"
                    : "info"
                }
                showIcon
                message={
                  "采购限价 " +
                  money(input.delivered_cap_unit_cents) +
                  "/株（含税到场） · 需求总额上限 " +
                  money(comparison.order_cap_cents)
                }
                description={
                  comparison.cap_status === "exceeds_lower_bound"
                    ? "除税出圃苗价已高于含税到场上限。报价前需复核苗价及供货条件。"
                    : "含税到场金额须按税费及运输条件复核。"
                }
              />
            )}
            {data.updated_at && (own.quantity > 0 || full) && (
              <Table<Row>
                size="small"
                rowKey="id"
                pagination={false}
                dataSource={displayRows}
                columns={[
                  { title: "项目（人民币，除税）", dataIndex: "label" },
                  {
                    title: "只供自有苗",
                    render: (_: unknown, r: Row) =>
                      !own.quantity
                        ? "无可供苗"
                        : r.id === "quantity"
                          ? r.own + " 株"
                          : amount(r.own),
                  },
                  ...(full
                    ? [
                        {
                          title: comparison.full_conditional
                            ? "外采配齐（有条件）"
                            : "外采配齐",
                          render: (_: unknown, r: Row) =>
                            r.id === "quantity"
                              ? r.full + " 株"
                              : amount(r.full),
                        },
                      ]
                    : []),
                ]}
              />
            )}
            {comparison.profit_difference_cents != null && (
              <p>
                配齐相对自供的预计毛利变化
                {" " + money(comparison.profit_difference_cents)}
              </p>
            )}
          </>
        )
      )}
      {editing && input && (
        <EditorModal
          editor={{
            title: "填写预算参数",
            fields,
            button: "保存并计算",
            initial: {
              ...Object.fromEntries(
                monetaryFields.map((f) => [
                  f.name,
                  input[f.name] == null ? undefined : input[f.name] / 100,
                ]),
              ),
              outside_quantity: input.outside_quantity,
              outside_confirmed: input.outside_confirmed
                ? "confirmed"
                : "pending",
            },
            children: (
              <p>除税运费按整批填写。自提免运填 0 元，待确认费用留空。</p>
            ),
            submit: async (v) => {
              const result = await post(
                path,
                {
                  ...Object.fromEntries(
                    monetaryFields.map((f) => [
                      f.name,
                      v[f.name] == null ? null : cents(v[f.name]),
                    ]),
                  ),
                  outside_quantity: v.outside_quantity ?? 0,
                  outside_confirmed: v.outside_confirmed === "confirmed",
                },
                "PUT",
              );
              setSaved(result);
              return result;
            },
          }}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
          onReload={() => {
            setEditing(false);
            refresh();
          }}
        />
      )}
    </Section>
  );
}

export function BudgetComparison({ p, user }: { p: Row; user: User }) {
  const lines: Row[] = p.lines.filter((l: Row) => l.confirmed);
  const [selected, setSelected] = useState<string>();
  const line = lines.find((l) => l.id === selected) ?? lines[0];
  if (!line)
    return (
      <Section title="供货预算比较">
        <p>先在「询价与配苗」确认一行需求，再测算供货预算。</p>
      </Section>
    );
  return (
    <>
      <Space wrap>
        <label htmlFor="budget-line">已确认询价行</label>
        <Select
          id="budget-line"
          value={line.id}
          onChange={setSelected}
          style={{ minWidth: 240 }}
          options={lines.map((l) => ({
            value: l.id,
            label:
              l.species +
              " · " +
              (basisNames[l.measurement] ?? "") +
              l.min_size +
              "–" +
              l.max_size +
              " " +
              l.unit +
              " · " +
              l.quantity +
              " 株 · " +
              l.delivery_date,
          }))}
        />
      </Space>
      <LineBudget line={line} key={line.id} user={user} />
    </>
  );
}
