import { useEffect, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Typography,
} from "antd";
import { api, ApiError } from "../../app/api";

export type Row = Record<string, any>;
export type Option = { label: string; value: string };
export type Field = {
  name: string;
  label: string;
  type?: "area" | "number" | "date" | "select";
  options?: Option[];
  optional?: boolean;
  min?: number;
  precision?: number;
};
export interface Editor {
  title: string;
  fields?: Field[];
  initial?: Row;
  children?: ReactNode;
  submit: (values: Row) => Promise<unknown>;
  button?: string;
}
export const money = (v: unknown) =>
  v == null
    ? "待结算"
    : new Intl.NumberFormat("zh-CN", {
        style: "currency",
        currency: "CNY",
      }).format(Number(v) / 100);
export const cents = (n: unknown) => Math.round(Number(n) * 100);
export const options = (rows: Row[], label: (r: Row) => string): Option[] =>
  rows.map((r) => ({ value: r.id, label: label(r) }));
export const post = <T = Row,>(
  path: string,
  values: Row = {},
  method = "POST",
  requestKey?: string,
) =>
  api<T>(path, {
    method,
    body: JSON.stringify(values),
    headers: requestKey ? { "idempotency-key": requestKey } : undefined,
  });
export const textColumn = (title: string, dataIndex: string) => ({
  title,
  dataIndex,
});
export function Fields({ fields }: { fields: Field[] }) {
  return (
    <>
      {fields.map((f) => (
        <Form.Item
          key={f.name}
          name={f.name}
          label={f.label}
          rules={[{ required: !f.optional, message: "请填写" + f.label }]}
        >
          {f.type === "select" ? (
            <Select showSearch optionFilterProp="label" options={f.options} />
          ) : f.type === "area" ? (
            <Input.TextArea rows={2} />
          ) : f.type === "number" ? (
            <InputNumber
              min={f.min ?? 0}
              precision={f.precision ?? 0}
              style={{ width: "100%" }}
            />
          ) : (
            <Input type={f.type === "date" ? "date" : "text"} />
          )}
        </Form.Item>
      ))}
    </>
  );
}
export function EditorModal({
  editor,
  onClose,
  onSaved,
  onReload,
}: {
  editor: Editor;
  onClose: () => void;
  onSaved: () => void;
  onReload: () => void;
}) {
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState(false),
    [form] = Form.useForm();
  return (
    <Modal
      open
      title={editor.title}
      onCancel={() => {
        if (!saving) onClose();
      }}
      maskClosable={false}
      width={680}
      footer={null}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={editor.initial}
        onFinish={async (values) => {
          setSaving(true);
          setError("");
          setConflict(false);
          try {
            await editor.submit(values);
            onSaved();
          } catch (e) {
            setError((e as Error).message);
            setConflict(e instanceof ApiError && e.status === 409);
          } finally {
            setSaving(false);
          }
        }}
      >
        <Fields fields={editor.fields ?? []} />
        {editor.children}
        {error && (
          <Alert
            type="error"
            showIcon
            message={error}
            action={
              conflict ? (
                <Button onClick={onReload}>重新载入核对</Button>
              ) : undefined
            }
            style={{ marginBottom: 12 }}
          />
        )}
        <Space>
          <Button type="primary" loading={saving} htmlType="submit">
            {editor.button ?? "保存"}
          </Button>
          <Button disabled={saving} onClick={onClose}>
            取消
          </Button>
        </Space>
      </Form>
    </Modal>
  );
}
export function Grid({ rows, columns }: { rows: Row[]; columns: any[] }) {
  return (
    <Table<Row>
      size="small"
      rowKey={(r) =>
        r.id ?? r.batch_id ?? r.inquiry_line_id ?? r.code ?? r.source_row
      }
      dataSource={rows}
      columns={columns}
      pagination={{ pageSize: 10, hideOnSinglePage: true }}
      locale={{ emptyText: "暂无记录" }}
    />
  );
}
export function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="work-list" style={{ marginTop: 16 }}>
      <div className="list-heading">
        <Typography.Title level={3} style={{ fontSize: 18, margin: 0 }}>
          {title}
        </Typography.Title>
        <Space wrap>{actions}</Space>
      </div>
      {children}
    </section>
  );
}
export function useRecord<T>(loader: () => Promise<T>, key: string) {
  const [record, setRecord] = useState<{ key: string; value: T }>(),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    loader()
      .then((d) => {
        if (active) setRecord({ key, value: d });
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [key, revision]);
  return {
    data: record?.key === key ? record.value : undefined,
    loading,
    error,
    reload: () => setRevision((v) => v + 1),
  };
}
