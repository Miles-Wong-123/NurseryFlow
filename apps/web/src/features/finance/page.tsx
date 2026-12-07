import { useState } from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Tabs,
} from "antd";
import { Link, useLocation } from "react-router-dom";
import { api, User } from "../../app/api";
import {
  cents,
  Editor,
  EditorModal,
  Grid,
  money,
  options,
  post,
  Row,
  Section,
  textColumn,
  useRecord,
} from "../sales/forms";
import { currency, nodeState, OrderDetail } from "./order-detail";

function AllocationLines({ nodes }: { nodes: Row[] }) {
  return (
    <Form.List name="lines">
      {(fields, { add, remove }) => (
        <>
          {fields.map((f) => (
            <Space key={f.key} wrap>
              <Form.Item
                label="合同付款节点"
                name={[f.name, "milestone_id"]}
                rules={[{ required: true }]}
              >
                <Select
                  style={{ minWidth: 240 }}
                  showSearch
                  optionFilterProp="label"
                  options={options(
                    nodes,
                    (r) =>
                      r.code +
                      " · " +
                      r.label +
                      " · 余额 " +
                      money(r.balance_cents),
                  )}
                />
              </Form.Item>
              <Form.Item
                label="本次分配（元）"
                name={[f.name, "value"]}
                rules={[{ required: true }]}
              >
                <InputNumber min={0.01} precision={2} />
              </Form.Item>
              <Button onClick={() => remove(f.name)}>移除</Button>
            </Space>
          ))}
          <p>
            <Button onClick={() => add({})}>添加付款节点</Button>
          </p>
        </>
      )}
    </Form.List>
  );
}
export default function FinancePage({ user }: { user: User }) {
  const location = useLocation();
  const key = location.pathname.split("/")[2] ?? "";
  const { data, error, loading, reload } = useRecord(
    async () => api<Row>(key ? "/finance/orders/" + key : "/finance"),
    key,
  );
  const [editor, setEditor] = useState<Editor>(),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("全部"),
    [notice, setNotice] = useState("");
  const write = ["admin", "finance"].includes(user.role);
  function payment() {
    setEditor({
      title: "登记到账",
      fields: [
        {
          name: "customer_id",
          label: "付款客户",
          type: "select",
          options: options(data!.customers, (r) => r.code + " · " + r.name),
        },
        { name: "received_on", label: "到账日期", type: "date" },
        { name: "reference", label: "银行流水号" },
        {
          name: "value",
          label: "到账金额（元）",
          type: "number",
          min: 0.01,
          precision: 2,
        },
      ],
      submit: (v) =>
        post("/finance/payments", { ...v, amount_cents: cents(v.value) }),
    });
  }
  function allocate(p: Row) {
    const requestKey = crypto.randomUUID();
    const nodes = data!.nodes.filter(
      (n: Row) => n.customer_id === p.customer_id && n.balance_cents > 0,
    );
    setEditor({
      title: "分配 " + p.reference + " · 可分配 " + money(p.unallocated_cents),
      children: <AllocationLines nodes={nodes} />,
      initial: { lines: [{}] },
      submit: (v) =>
        post(
          "/finance/payments/" + p.id + "/allocate",
          {
            lines: v.lines.map((l: Row) => ({
              milestone_id: l.milestone_id,
              amount_cents: cents(l.value),
            })),
          },
          "POST",
          requestKey,
        ),
    });
  }
  const matches = (r: Row) =>
    [r.customer_name, r.project_name, r.code, r.label, r.reference].some((x) =>
      String(x ?? "").includes(search),
    );
  return (
    <>
      <div className="page-heading">
        <div>
          {key && <Link to="/finance">返回应收回款</Link>}
          <h1>{key ? (data?.code ?? "订单财务详情") : "应收与回款"}</h1>
        </div>
        {!key && data && write && (
          <Button type="primary" onClick={payment}>
            登记到账
          </Button>
        )}
      </div>
      {loading && <Spin />}
      {error && (
        <Alert
          type="error"
          message={error}
          action={<Button onClick={reload}>重新载入</Button>}
        />
      )}
      {notice && (
        <Alert
          type="success"
          message={notice}
          closable
          onClose={() => setNotice("")}
        />
      )}
      {key && data && (
        <OrderDetail order={data} edit={setEditor} write={write} />
      )}
      {!key && data && (
        <>
          <div className="metric-grid">
            {[
              ["合同未收", "outstanding_cents"],
              ["已触发待收", "due_cents"],
              ["逾期未收", "overdue_cents"],
            ].map(([label, k]) => (
              <div className="metric" key={k}>
                <span>{label}</span>
                <strong>
                  {money(
                    data.orders.reduce(
                      (n: number, r: Row) => n + Number(r[k]),
                      0,
                    ),
                  )}
                </strong>
              </div>
            ))}
          </div>
          <Input.Search
            style={{ marginTop: 16 }}
            aria-label="搜索订单、客户或流水"
            placeholder="搜索订单、项目、客户或银行流水"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Tabs
            items={[
              {
                key: "orders",
                label: "订单余额",
                children: (
                  <Section title="订单余额与毛利">
                    <Grid
                      rows={data.orders.filter(matches)}
                      columns={[
                        {
                          title: "订单号",
                          render: (_: unknown, r: Row) => (
                            <Link to={"/finance/" + r.id}>{r.code}</Link>
                          ),
                        },
                        textColumn("项目", "project_name"),
                        textColumn("客户", "customer_name"),
                        currency("合同未收", "outstanding_cents"),
                        currency("已触发待收", "due_cents"),
                        currency("逾期", "overdue_cents"),
                        {
                          title: "当前毛利",
                          render: (_: unknown, r: Row) =>
                            r.pending_stock_batches
                              ? "批次成本待确认"
                              : money(r.current_profit_cents),
                        },
                        currency("结算毛利", "settled_profit_cents"),
                      ]}
                    />
                  </Section>
                ),
              },
              {
                key: "nodes",
                label: "到期节点",
                children: (
                  <Section
                    title="节点明细"
                    actions={
                      <Select
                        aria-label="节点状态"
                        value={filter}
                        onChange={setFilter}
                        options={[
                          "全部",
                          "七日内到期",
                          "已逾期",
                          "已触发待收",
                          "尚未触发",
                          "已收清",
                        ].map((value) => ({ value, label: value }))}
                      />
                    }
                  >
                    <Grid
                      rows={data.nodes.filter(
                        (r: Row) =>
                          matches(r) &&
                          (filter === "全部" || nodeState(r) === filter),
                      )}
                      columns={[
                        {
                          title: "订单",
                          render: (_: unknown, r: Row) => (
                            <Link to={"/finance/" + r.order_id}>{r.code}</Link>
                          ),
                        },
                        textColumn("节点", "label"),
                        textColumn("到期日", "due_date"),
                        currency("合同金额", "amount_cents"),
                        currency("已核销", "paid_cents"),
                        currency("未收", "balance_cents"),
                        {
                          title: "状态",
                          render: (_: unknown, r: Row) => nodeState(r),
                        },
                      ]}
                    />
                  </Section>
                ),
              },
              {
                key: "payments",
                label: "到账与核销",
                children: (
                  <Section title="银行到账">
                    <Grid
                      rows={data.payments.filter(matches)}
                      columns={[
                        textColumn("流水号", "reference"),
                        textColumn("客户", "customer_name"),
                        textColumn("到账日", "received_on"),
                        currency("到账金额", "amount_cents"),
                        currency("未分配", "unallocated_cents"),
                        {
                          title: "操作",
                          render: (_: unknown, r: Row) =>
                            write &&
                            r.unallocated_cents > 0 && (
                              <Button onClick={() => allocate(r)}>
                                分配到账
                              </Button>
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
      )}
      {editor && (
        <EditorModal
          onReload={() => {
            setEditor(undefined);
            setNotice("");
            reload();
          }}
          editor={editor}
          onClose={() => setEditor(undefined)}
          onSaved={() => {
            setEditor(undefined);
            setNotice("保存成功");
            reload();
          }}
        />
      )}
    </>
  );
}
