import { Col, Form, Input, InputNumber, Row as LayoutRow } from "antd";
import { batchDimensions } from "../../shared/tree-specifications";
import { today, type Row } from "../../shared/record-forms";

export function hasRanges(v: Row) {
  return batchDimensions.some((d) => v[d.min] != null || v[d.max] != null);
}

export function measurementValues(v: Row) {
  return Object.fromEntries(
    batchDimensions.flatMap((d) => [
      [d.min, v[d.min]],
      [d.max, v[d.max]],
    ]),
  );
}

export function BatchRangeFields({
  values,
  task,
}: {
  values: Row;
  task?: Row;
}) {
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "0 0 12px" }}>
      <legend>批次实测范围</legend>
      <p>
        按本批合格苗的最小值和最大值填写。未测的项目留空。只有一个实测值时，两端填相同数值。
      </p>
      {batchDimensions.map((d) => {
        const required =
          task?.measurement === d.basis ||
          (d.basis === "crown" && task?.min_crown_m != null) ||
          (d.basis === "height" && task?.min_height_m != null);
        return (
          <LayoutRow key={d.basis} gutter={12}>
            <Col span={12}>
              <Form.Item
                name={d.min}
                label={d.label + "下限（" + d.unit + "）"}
                dependencies={[d.max]}
                rules={[
                  {
                    required: required || values[d.max] != null,
                    message: "请填写" + d.label + "下限",
                  },
                  {
                    type: "number",
                    min: 0.000001,
                    message: "实测值必须大于 0",
                  },
                ]}
              >
                <InputNumber
                  min={0.000001}
                  step={0.1}
                  style={{ width: "100%" }}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name={d.max}
                label={d.label + "上限（" + d.unit + "）"}
                dependencies={[d.min]}
                rules={[
                  {
                    required: values[d.min] != null,
                    message: "请填写" + d.label + "上限",
                  },
                  {
                    type: "number",
                    min: values[d.min] ?? 0.000001,
                    message: "上限不能小于下限",
                  },
                ]}
              >
                <InputNumber
                  min={0.000001}
                  step={0.1}
                  style={{ width: "100%" }}
                />
              </Form.Item>
            </Col>
          </LayoutRow>
        );
      })}
    </fieldset>
  );
}

export function InitialMeasurementFields({ values }: { values: Row }) {
  return (
    <>
      <BatchRangeFields values={values} />
      {hasRanges(values) && (
        <>
          <Form.Item
            name="measuredOn"
            label="实测日期"
            initialValue={today()}
            preserve={false}
            rules={[{ required: true }]}
          >
            <Input type="date" />
          </Form.Item>
          <LayoutRow gutter={12}>
            {(
              [
                ["observedQuantity", "测量数量（株）", values.onHand, 1],
                ["qualified", "合格数量（株）", values.observedQuantity, 0],
              ] as const
            ).map(([key, label, max, min]) => (
              <Col key={key} span={12}>
                <Form.Item
                  name={key}
                  label={label}
                  preserve={false}
                  rules={[
                    {
                      required: true,
                      type: "integer",
                      min,
                      max,
                      message: "请核对" + label,
                    },
                  ]}
                >
                  <InputNumber
                    min={min}
                    max={max}
                    precision={0}
                    style={{ width: "100%" }}
                  />
                </Form.Item>
              </Col>
            ))}
          </LayoutRow>
          <Form.Item
            name="treeShape"
            label="树形"
            rules={[{ required: true, whitespace: true }]}
            preserve={false}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="plannedRootBallCm"
            label="计划起挖土球直径（cm）"
            preserve={false}
          >
            <InputNumber min={0.1} step={0.1} />
          </Form.Item>
        </>
      )}
    </>
  );
}
