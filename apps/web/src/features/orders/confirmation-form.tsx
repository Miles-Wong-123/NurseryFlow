import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Select,
  Typography,
} from "antd";
import {
  Mutation,
  Option,
  Row,
  opt,
  post,
  today,
  yuan,
} from "../../shared/record-forms";
export function confirmationForm(
  quotes: Row[],
  held: Row[],
  batchOptions: Option[],
): Mutation {
  return {
    title: "确认订单和锁苗",
    initial: {
      milestones: [
        { triggerCondition: "contract", name: "合同款", dueDate: today() },
      ],
      allocations: [{}],
    },
    fields: [
      {
        key: "quoteId",
        label: "已发布报价",
        type: "select",
        options: quotes.map((q) => ({
          value: q.id,
          label:
            q.project_code + " · V" + q.version + " · " + yuan(q.total_cents),
        })),
      },
      { key: "customerConfirmation", label: "客户确认依据" },
      { key: "contractRef", label: "合同编号或依据" },
      { key: "deliveryDate", label: "整单最迟到场日期", type: "date" },
    ],
    content: (v, form) => {
      const q = quotes.find((q) => q.id === v.quoteId),
        lines: Row[] = q?.lines ?? [];
      return (
        <>
          {lines.length > 0 && (
            <Button
              type="link"
              onClick={() => {
                const dates = lines
                  .map((l) => l.spec?.delivery_date)
                  .filter(Boolean)
                  .sort();
                if (dates.length)
                  form.setFieldValue("deliveryDate", dates[dates.length - 1]);
              }}
            >
              采用报价的最晚交期
            </Button>
          )}
          <Typography.Title level={5}>按报价明细分配</Typography.Title>
          <Form.List name="allocations">
            {(fields, { add, remove }) => (
              <>
                {fields.map((f) => {
                  const row = v.allocations?.[f.name] ?? {},
                    line = lines.find((l) => l.id === row.quoteLineId);
                  const matching = held.filter(
                    (h) =>
                      h.status === "active" &&
                      h.inquiry_line_id === line?.inquiry_line_id,
                  );
                  return (
                    <Card key={f.key} size="small" style={{ marginBottom: 8 }}>
                      <Form.Item
                        label="报价行"
                        name={[f.name, "quoteLineId"]}
                        rules={[{ required: true }]}
                      >
                        <Select
                          options={lines.map((l) => ({
                            value: l.id,
                            label: [
                              l.description,
                              l.quantity + " 株",
                              l.spec?.delivery_date,
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          }))}
                        />
                      </Form.Item>
                      <Form.Item
                        label="转入预留（选填）"
                        name={[f.name, "reservationId"]}
                      >
                        <Select
                          allowClear
                          options={matching.map((r) => ({
                            value: r.id,
                            label: r.batch_code + " · " + r.quantity + " 株",
                          }))}
                          onChange={(val) => {
                            const r = matching.find((h) => h.id === val);
                            if (r) {
                              form.setFieldValue(
                                ["allocations", f.name, "batchId"],
                                r.batch_id,
                              );
                              form.setFieldValue(
                                ["allocations", f.name, "quantity"],
                                r.quantity,
                              );
                            }
                          }}
                        />
                      </Form.Item>
                      <Form.Item
                        label="锁定批次"
                        name={[f.name, "batchId"]}
                        rules={[{ required: true }]}
                      >
                        <Select
                          showSearch
                          optionFilterProp="label"
                          options={batchOptions}
                        />
                      </Form.Item>
                      <Form.Item
                        label="锁定数量（株）"
                        name={[f.name, "quantity"]}
                        rules={[{ required: true }]}
                      >
                        <InputNumber min={1} />
                      </Form.Item>
                      <Button size="small" onClick={() => remove(f.name)}>
                        移除分配
                      </Button>
                    </Card>
                  );
                })}
                <Button onClick={() => add({})}>添加批次分配</Button>
              </>
            )}
          </Form.List>
          <Typography.Title level={5}>
            付款节点 {q && " · 合计 " + yuan(q.total_cents)}
          </Typography.Title>
          <Form.List name="milestones">
            {(fields, { add, remove }) => (
              <>
                {fields.map((f) => (
                  <Card size="small" key={f.key} style={{ marginBottom: 8 }}>
                    <Form.Item
                      label="节点名称"
                      name={[f.name, "name"]}
                      rules={[{ required: true }]}
                    >
                      <Input />
                    </Form.Item>
                    <Form.Item
                      label="付款金额（元）"
                      name={[f.name, "amount"]}
                      rules={[{ required: true }]}
                    >
                      <InputNumber min={0.01} precision={2} />
                    </Form.Item>
                    <Form.Item
                      label="到期日"
                      name={[f.name, "dueDate"]}
                      rules={[{ required: true }]}
                    >
                      <Input type="date" />
                    </Form.Item>
                    <Form.Item
                      label="触发条件"
                      name={[f.name, "triggerCondition"]}
                      rules={[{ required: true }]}
                    >
                      <Select
                        options={opt({
                          contract: "合同确认",
                          acceptance: "整单验收",
                          manual: "人工确认",
                        })}
                      />
                    </Form.Item>
                    <Button size="small" onClick={() => remove(f.name)}>
                      移除节点
                    </Button>
                  </Card>
                ))}
                <Button
                  onClick={() =>
                    add({ triggerCondition: "acceptance", dueDate: today() })
                  }
                >
                  添加付款节点
                </Button>
              </>
            )}
          </Form.List>
          <br />
        </>
      );
    },
    submit: (v, k) =>
      post(
        "/orders",
        {
          ...v,
          milestones: v.milestones.map((m: Row) => ({
            ...m,
            amountCents: Math.round(m.amount * 100),
          })),
        },
        k,
      ),
  };
}
