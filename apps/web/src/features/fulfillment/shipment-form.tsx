import { Button, Card, Form, InputNumber, Select } from "antd";
import { Mutation, post, Row, today } from "../../shared/record-forms";
export function shipmentForm(
  id: string,
  version: number,
  allocations: Row[],
): Mutation {
  const open: Row[] = allocations.filter((a: Row) => a.quantity > a.shipped);
  return {
    title: "登记车次出圃",
    initial: { shipDate: today(), lines: [{}] },
    fields: [
      { key: "vehicle", label: "车牌或车次说明" },
      { key: "shipDate", label: "出圃日期", type: "date" },
      { key: "documents", label: "随车资料（单据名称或编号）" },
    ],
    content: () => (
      <Form.List name="lines">
        {(fields, { add, remove }) => (
          <>
            {fields.map((f) => (
              <Card key={f.key} size="small">
                <Form.Item
                  label="挖装明细"
                  name={[f.name, "allocationId"]}
                  rules={[{ required: true }]}
                >
                  <Select
                    options={open.map((a) => ({
                      value: a.id,
                      label: `${a.batch_code} · ${a.plot_name} · 待发 ${a.quantity - a.shipped} 株${a.issue_id ? "（补发）" : ""}`,
                    }))}
                  />
                </Form.Item>
                <Form.Item
                  label="本车实发（株）"
                  name={[f.name, "quantity"]}
                  rules={[{ required: true }]}
                >
                  <InputNumber min={1} />
                </Form.Item>
                <Button onClick={() => remove(f.name)}>移除此行</Button>
              </Card>
            ))}
            <Button style={{ margin: "8px 0" }} onClick={() => add({})}>
              添加本车明细
            </Button>
          </>
        )}
      </Form.List>
    ),
    submit: (v, k) =>
      post("/fulfillment/shipments", { ...v, version, orderId: id }, k),
  };
}
