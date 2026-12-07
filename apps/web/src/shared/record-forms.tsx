import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
} from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../app/api";
export type Row = Record<string, any>;
export type Option = { label: string; value: string };
export type Field = {
  key: string;
  label: string;
  type?: "number" | "date" | "datetime-local" | "select" | "textarea" | "file";
  options?: Option[];
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  show?: (v: Row) => boolean;
};
export const opt = (values: Record<string, string>): Option[] =>
  Object.entries(values).map(([value, label]) => ({ value, label }));
export const basis: Record<string, string> = {
  dbh: "胸径",
  ground: "地径",
  height: "树高",
  crown: "冠幅",
};
export const states: Record<string, string> = {
  confirmed: "已确认",
  cancelled: "已取消",
  adjusted: "已调整",
  active: "预留中",
  expired: "已到期",
  converted: "已转锁",
  open: "待处理",
  closed: "已关闭",
};
export const operations: Record<string, string> = {
  plant: "种植登记",
  count: "盘点更正",
  loss: "损耗",
  split: "拆批",
  transplant: "移栽",
  measurement: "现场复测",
  pause: "暂停供苗",
  resume: "恢复供苗",
  reserve: "预留",
  lock: "正式锁定",
  adjust: "变更分配",
  release: "取消预留",
  expire: "预留到期",
  convert: "预留转锁",
  ship: "出圃",
  replacement: "补发锁定",
  replace: "补发",
  return: "退回待检",
  accepted: "补苗验收",
  discount: "折让",
  close: "关闭",
};
export const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(
    new Date(),
  );
export const stamp = (v: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Shanghai",
  }).format(new Date(v));
export const yuan = (v: any) =>
  "¥" +
  (Number(v) / 100).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [rev, setRev] = useState(0);
  const reload = useCallback(() => setRev((n) => n + 1), []);
  useEffect(() => {
    let stopped = false;
    setData(null);
    setError("");
    if (!path) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api<T>(path)
      .then((d) => {
        if (!stopped) setData(d);
      })
      .catch((e) => {
        if (!stopped) setError(e.message);
      })
      .finally(() => {
        if (!stopped) setLoading(false);
      });
    return () => {
      stopped = true;
    };
  }, [path, rev]);
  return { data, error, loading, reload };
}
export function Feedback({
  error,
  loading,
  reload,
}: {
  error: string;
  loading: boolean;
  reload: () => void;
}) {
  if (error)
    return (
      <Alert
        type="error"
        showIcon
        message={error}
        action={
          <Button size="small" onClick={reload}>
            重新载入
          </Button>
        }
      />
    );
  return loading ? <Spin aria-label="正在加载" /> : null;
}
export type Mutation = {
  title: string;
  fields: Field[];
  initial?: Row;
  submit: (v: Row, key: string) => Promise<any>;
  beforeFields?: (v: Row) => React.ReactNode;
  content?: (v: Row, form: any) => React.ReactNode;
};
export async function post(path: string, v: Row, key: string) {
  return api<Row>(path, {
    method: "POST",
    headers: { "idempotency-key": key },
    body: JSON.stringify(v),
  });
}
const uploadedFiles = new WeakMap<File, Map<string, string>>();
export async function upload(
  file: File | undefined,
  kind: string,
  owner: string,
) {
  if (!file) return undefined;
  const path = "/attachments/" + kind + "/" + owner;
  const saved = uploadedFiles.get(file)?.get(path);
  if (saved) return saved;
  const body = new FormData();
  body.append("file", file);
  const result = await api<Row>(path, { method: "POST", body });
  const map = uploadedFiles.get(file) ?? new Map();
  map.set(path, result.id);
  uploadedFiles.set(file, map);
  return result.id as string;
}
export function Entry({
  action,
  close,
  saved,
}: {
  action: Mutation;
  close: () => void;
  saved: (r: any) => void;
}) {
  const [form] = Form.useForm(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const values = Form.useWatch([], form) ?? action.initial ?? {};
  const attempted = useRef({ signature: "", key: crypto.randomUUID() });
  async function submit(v: Row) {
    setBusy(true);
    setError("");
    const signature = JSON.stringify(v, (k, x) =>
      x instanceof File ? [x.name, x.size, x.lastModified] : x,
    );
    if (attempted.current.signature !== signature)
      attempted.current = { signature, key: crypto.randomUUID() };
    try {
      saved(await action.submit(v, attempted.current.key));
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title={action.title}
      onCancel={busy ? undefined : close}
      footer={null}
      maskClosable={false}
      width={560}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={action.initial}
        onFinish={submit}
      >
        {action.beforeFields?.(values)}
        {action.fields.map(
          (f) =>
            (!f.show || f.show(values)) && (
              <Form.Item
                key={f.key}
                name={f.key}
                label={f.label}
                required={f.required !== false}
                rules={[
                  {
                    required: f.required !== false,
                    message: "请填写" + f.label,
                  },
                ]}
                preserve={false}
                {...(f.type === "file"
                  ? {
                      getValueFromEvent: (
                        e: React.ChangeEvent<HTMLInputElement>,
                      ) => e.target.files?.[0],
                      getValueProps: () => ({}),
                    }
                  : {})}
              >
                {f.type === "select" ? (
                  <Select
                    options={f.options}
                    showSearch
                    optionFilterProp="label"
                    allowClear={f.required === false}
                  />
                ) : f.type === "number" ? (
                  <InputNumber
                    style={{ width: "100%" }}
                    min={f.min ?? 0}
                    max={f.max}
                    step={f.step ?? 1}
                  />
                ) : f.type === "textarea" ? (
                  <Input.TextArea rows={2} />
                ) : f.type === "file" ? (
                  <input
                    type="file"
                    accept="image/jpeg,image/png,application/pdf"
                  />
                ) : (
                  <Input type={f.type ?? "text"} />
                )}
              </Form.Item>
            ),
        )}
        {action.content?.(values, form)}
        {error && (
          <Alert
            showIcon
            type="error"
            message={error}
            style={{ marginBottom: 12 }}
          />
        )}
        <Space wrap>
          <Button
            htmlType="submit"
            aria-label="保存"
            type="primary"
            loading={busy}
          >
            保存
          </Button>
          <Button disabled={busy} onClick={close}>
            返回核对
          </Button>
        </Space>
      </Form>
    </Modal>
  );
}
export function DocLink({ id, name }: { id?: string; name: string }) {
  return id ? (
    <a
      href={"/api/v1/attachments/" + id + "/download"}
      target="_blank"
      rel="noreferrer"
    >
      {name}
    </a>
  ) : null;
}
