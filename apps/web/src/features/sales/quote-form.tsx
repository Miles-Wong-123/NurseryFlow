import { Button, Form, Input, InputNumber, Select, Space } from "antd";
import { cents, options, type Row } from "./forms";
export const kinds: Record<string, string> = {
  tree: "苗木",
  digging: "挖装",
  transport: "运输",
  service: "服务",
  other: "其他",
};
export const quoteStates: Record<string, string> = {
  draft: "草稿",
  pending: "待审批",
  approved: "可发布",
  published: "已发布",
  rejected: "已退回",
};
export const exceptionNames: Record<string, string> = {
  floor: "低于底价",
  delivered_cap: "超过含税到场限价",
  delivered_cap_scope: "多行报价需核对到场费用归属",
  margin: "毛利不足",
  term: "账期例外",
};
export const basisNames: Record<string, string> = {
  dbh: "胸径",
  ground: "地径",
  height: "树高",
  crown: "冠幅",
};
export const taskNames: Record<string, string> = {
  remeasure: "复测",
  shortage: "补足缺口",
  split: "分批供货",
  source: "外调",
};
export const labels = (items: Record<string, string>) =>
  Object.entries(items).map(([value, label]) => ({ value, label }));
export function quotePayload(v: Row) {
  return {
    ...v,
    lines: v.lines.map((l: Row) => ({
      ...l,
      quantity: l.kind === "tree" ? l.tree_quantity : l.quantity,
      unit_price_cents: cents(l.price),
      unit_cost_cents: cents(l.cost),
      tax_bps: cents(l.tax),
    })),
  };
}
function QuoteItem({ index, inquiries }: { index: number; inquiries: Row[] }) {
  const kind = Form.useWatch(["lines", index, "kind"]);
  const inquiryId = Form.useWatch(["lines", index, "inquiry_line_id"]);
  const requested = inquiries.find((r) => r.id === inquiryId)?.quantity;
  const req = [{ required: true, message: "请补全" }];
  return (
    <>
      <Form.Item name={[index, "kind"]} label="计价项目" rules={req}>
        <Select
          options={labels(
            Object.fromEntries(
              Object.entries(kinds).filter(([key]) => key !== "other"),
            ),
          )}
        />
      </Form.Item>
      {kind === "tree" ? (
        <>
          <Form.Item
            name={[index, "inquiry_line_id"]}
            label="已确认询价行"
            rules={req}
          >
            <Select
              options={options(
                inquiries,
                (r) =>
                  r.species +
                  " · " +
                  basisNames[r.measurement] +
                  " " +
                  r.min_size +
                  "–" +
                  r.max_size +
                  " " +
                  r.unit +
                  " · " +
                  r.quantity +
                  " 株 · " +
                  r.delivery_date,
              )}
            />
          </Form.Item>
          <Form.Item name={[index, "tree_quantity"]} label="本次报价株数">
            <InputNumber
              min={1}
              max={requested}
              precision={0}
              placeholder={String(requested ?? "")}
            />
          </Form.Item>
        </>
      ) : (
        <Space wrap>
          <Form.Item name={[index, "description"]} label="费用名称" rules={req}>
            <Input />
          </Form.Item>
          <Form.Item name={[index, "quantity"]} label="计价数量" rules={req}>
            <InputNumber min={1} precision={0} />
          </Form.Item>
        </Space>
      )}
      <Space wrap>
        {[
          ["price", "含税单价（元）"],
          ["tax", "税率（%）"],
          ["cost", "预计单位直接成本（元）"],
        ].map(([name, label]) => (
          <Form.Item key={name} name={[index, name]} label={label} rules={req}>
            <InputNumber
              min={0}
              max={name === "tax" ? 100 : undefined}
              precision={2}
            />
          </Form.Item>
        ))}
      </Space>
      <Form.Item name={[index, "cost_basis"]} label="成本依据" rules={req}>
        <Input placeholder="批次成本快照或费用测算凭据" />
      </Form.Item>
    </>
  );
}
export function QuoteLines({ inquiries }: { inquiries: Row[] }) {
  return (
    <Form.List name="lines">
      {(fields, { add, remove }) => (
        <>
          {fields.map((f) => (
            <section
              key={f.key}
              style={{ borderTop: "1px solid #dbe2da", paddingTop: 12 }}
            >
              <QuoteItem index={f.name} inquiries={inquiries} />
              <Button size="small" danger onClick={() => remove(f.name)}>
                删除明细
              </Button>
            </section>
          ))}
          <Button
            style={{ margin: "12px 0" }}
            onClick={() =>
              add({ kind: "service", quantity: 1, tax: 0, cost: 0 })
            }
          >
            添加报价明细
          </Button>
        </>
      )}
    </Form.List>
  );
}
