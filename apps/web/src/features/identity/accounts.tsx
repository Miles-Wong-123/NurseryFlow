import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
} from "antd";
import {
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { api, type User } from "../../app/api";
import "./identity.css";

type Account = User & { enabled: boolean; version: number; createdAt: string };
type Draft = {
  username: string;
  displayName: string;
  role: User["role"];
  enabled: boolean;
  password?: string;
};
type AuditItem = {
  id: string;
  action: string;
  entity: string;
  entityId: string;
  actorName: string | null;
  createdAt: string;
  details: unknown;
};
const roleName = {
  admin: "管理员",
  boss: "老板",
  sales: "销售",
  nursery: "苗圃",
  finance: "财务",
};
const roleOptions = Object.entries(roleName).map(([value, label]) => ({
  value,
  label,
}));
const actionName: Record<string, string> = {
  "account-created": "创建账号",
  "account-updated": "更新账号",
  "account-seeded": "初始化开发账号",
  "admin-initialized": "初始化管理员",
  "password-changed": "修改密码",
  "attachment-uploaded": "上传附件",
};
function message(e: unknown) {
  return e instanceof Error ? e.message : "服务暂时不可用";
}

function AuditLog() {
  const [entity, setEntity] = useState("");
  const [id, setId] = useState("");
  const [filter, setFilter] = useState({ entity: "", id: "" });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: AuditItem[]; hasNext: boolean }>({
    items: [],
    hasNext: false,
  });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    const query = new URLSearchParams({
      entity: filter.entity,
      entityId: filter.id,
      page: String(page),
    });
    api<typeof data>("/audit?" + query)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) setError(message(e));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [filter, page]);
  return (
    <section aria-label="操作审计">
      <form
        className="nf-account-tools"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setFilter({ entity: entity.trim(), id: id.trim() });
        }}
      >
        <Space wrap>
          <Input
            aria-label="对象类型"
            placeholder="对象类型"
            value={entity}
            onChange={(e) => setEntity(e.target.value)}
          />
          <Input
            aria-label="对象编号"
            placeholder="对象编号"
            value={id}
            onChange={(e) => setId(e.target.value)}
          />
          <Button htmlType="submit" icon={<SearchOutlined />}>
            查询记录
          </Button>
        </Space>
      </form>
      {error ? (
        <Alert type="error" showIcon message={error} />
      ) : busy ? (
        <Spin aria-label="正在加载审计" />
      ) : data.items.length === 0 ? (
        <Empty description="没有匹配的审计记录" />
      ) : (
        <ol className="nf-account-log">
          {data.items.map((row) => (
            <li key={row.id}>
              <strong>{actionName[row.action] ?? row.action}</strong> ·{" "}
              {row.actorName ?? "系统"}
              <p>
                <time dateTime={row.createdAt}>
                  {new Intl.DateTimeFormat("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(new Date(row.createdAt))}
                </time>{" "}
                · {row.entity} · <code>{row.entityId}</code>
              </p>
              <details>
                <summary>变更摘要</summary>
                <pre>{JSON.stringify(row.details, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ol>
      )}
      <Space>
        <Button disabled={page === 1 || busy} onClick={() => setPage(page - 1)}>
          上一页
        </Button>
        第 {page} 页
        <Button
          disabled={!data.hasNext || busy}
          onClick={() => setPage(page + 1)}
        >
          下一页
        </Button>
      </Space>
    </section>
  );
}

export default function Accounts({ user }: { user: User }) {
  const [rows, setRows] = useState<Account[]>([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"any" | "enabled" | "disabled">("any");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editing, setEditing] = useState<Account | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [form] = Form.useForm<Draft>();
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setRows(await api<Account[]>("/accounts"));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (user.role === "admin") void load();
  }, [load, user.role]);
  function edit(row: Account | null) {
    setSuccess("");
    setFormError("");
    setEditing(row);
    setOpen(true);
    form.resetFields();
    form.setFieldsValue({
      username: row?.username ?? "",
      displayName: row?.displayName ?? "",
      role: row?.role ?? "sales",
      enabled: row?.enabled ?? true,
      password: "",
    });
  }
  async function save(values: Draft) {
    setSaving(true);
    setFormError("");
    try {
      const body = editing
        ? {
            displayName: values.displayName,
            role: values.role,
            enabled: values.enabled,
            version: editing.version,
            ...(values.password ? { password: values.password } : {}),
          }
        : values;
      await api(editing ? "/accounts/" + editing.id : "/accounts", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      setOpen(false);
      setSuccess(editing ? "账户资料已保存" : "账号已创建，首次登录须修改密码");
      await load();
    } catch (e) {
      setFormError(message(e));
    } finally {
      setSaving(false);
    }
  }
  if (user.role !== "admin")
    return <Alert type="error" message="当前岗位无权访问系统设置" />;
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (r.username + " " + r.displayName + " " + roleName[r.role])
        .toLowerCase()
        .includes(query) &&
      (status === "any" || r.enabled === (status === "enabled")),
  );
  const state = (r: Account) => (
    <Space size={2} wrap>
      <Tag color={r.enabled ? "green" : "default"}>
        {r.enabled ? "已启用" : "已停用"}
      </Tag>
      {r.mustChangePassword && r.enabled && <Tag>待改密</Tag>}
    </Space>
  );
  return (
    <section className="nf-account-page">
      <Tabs
        items={[
          {
            key: "accounts",
            label: "岗位账号",
            children: (
              <>
                <div className="nf-account-tools">
                  <Space wrap>
                    <Input
                      aria-label="搜索账户"
                      prefix={<SearchOutlined />}
                      placeholder="搜索姓名、账号或岗位"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      allowClear
                    />
                    <Select
                      aria-label="账号状态"
                      value={status}
                      onChange={setStatus}
                      options={[
                        { value: "any", label: "全部状态" },
                        { value: "enabled", label: "已启用" },
                        { value: "disabled", label: "已停用" },
                      ]}
                    />
                  </Space>
                  <Space>
                    <Button
                      aria-label="刷新账号列表"
                      icon={<ReloadOutlined />}
                      onClick={load}
                    />
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => edit(null)}
                    >
                      新建账号
                    </Button>
                  </Space>
                </div>
                {error && <Alert type="error" showIcon message={error} />}
                {success && (
                  <Alert
                    type="success"
                    showIcon
                    closable
                    message={success}
                    onClose={() => setSuccess("")}
                  />
                )}
                <div className="nf-accounts-desktop">
                  <Table<Account>
                    rowKey="id"
                    loading={busy}
                    dataSource={filtered}
                    locale={{ emptyText: "没有匹配的账号" }}
                    pagination={{ pageSize: 10, hideOnSinglePage: true }}
                    columns={[
                      { title: "姓名", dataIndex: "displayName" },
                      { title: "账号", dataIndex: "username" },
                      {
                        title: "岗位",
                        dataIndex: "role",
                        render: (role: User["role"]) => roleName[role],
                      },
                      { title: "状态", render: (_, r) => state(r) },
                      {
                        title: "操作",
                        render: (_, r) => (
                          <Button type="link" onClick={() => edit(r)}>
                            编辑
                          </Button>
                        ),
                      },
                    ]}
                  />
                </div>
                <div className="nf-accounts-mobile">
                  {busy ? (
                    <Spin />
                  ) : filtered.length ? (
                    filtered.map((r) => (
                      <article key={r.id}>
                        <strong>{r.displayName}</strong>
                        <span>{roleName[r.role]}</span>
                        <small>{r.username}</small>
                        {state(r)}
                        <Button type="link" onClick={() => edit(r)}>
                          编辑账号
                        </Button>
                      </article>
                    ))
                  ) : (
                    <Empty description="没有匹配的账号" />
                  )}
                </div>
              </>
            ),
          },
          { key: "audit", label: "操作审计", children: <AuditLog /> },
        ]}
      />
      <Modal
        forceRender
        open={open}
        title={editing ? "编辑账号" : "新建账号"}
        onCancel={() => {
          if (!saving) setOpen(false);
        }}
        okText="保存"
        cancelText="取消"
        onOk={() => form.submit()}
        confirmLoading={saving}
        maskClosable={!saving}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={save}
          requiredMark={false}
        >
          <Form.Item
            name="username"
            label="登录账号"
            rules={[
              { required: true, message: "请输入登录账号" },
              {
                pattern: /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,63}$/,
                message: "使用 2 至 64 位字母、数字、点、下划线或连字符",
              },
            ]}
          >
            <Input disabled={Boolean(editing)} autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="displayName"
            label="姓名"
            rules={[
              { required: true, whitespace: true, message: "请输入姓名" },
            ]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="role" label="岗位" rules={[{ required: true }]}>
            <Select options={roleOptions} />
          </Form.Item>
          {editing && (
            <Form.Item name="enabled" label="账户状态" valuePropName="checked">
              <Switch checkedChildren="启用" unCheckedChildren="停用" />
            </Form.Item>
          )}
          <Form.Item
            name="password"
            label={editing ? "重置临时密码" : "临时密码"}
            extra={
              editing
                ? "留空可保留现有密码。重置后须重新登录并改密。"
                : "首次登录时，用户需要设置自己的新密码。"
            }
            rules={[
              { required: !editing, message: "请输入临时密码" },
              { min: 12, message: "密码至少 12 个字符" },
            ]}
          >
            <Input.Password maxLength={128} autoComplete="new-password" />
          </Form.Item>
          {formError && (
            <Alert
              type="error"
              showIcon
              message={formError}
              action={
                <Button
                  type="link"
                  onClick={async () => {
                    await load();
                    setOpen(false);
                  }}
                >
                  重新载入
                </Button>
              }
            />
          )}
        </Form>
      </Modal>
    </section>
  );
}
