import { BudgetComparison } from "./budget-comparison";
import { ProjectInquiry } from "./project-inquiry";
import { ProjectQuotes } from "./project-quotes";
import { useState } from "react";
import { Alert, Button, Input, Space, Spin, Tabs, Tag } from "antd";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, User } from "../../app/api";
import {
  cents,
  Editor,
  EditorModal,
  Grid,
  options,
  post,
  Row,
  Section,
  textColumn,
  useRecord,
} from "./forms";

import { CsvImport } from "./csv-import";

type SalesData = {
  customers: Row[];
  projects: Row[];
  rules: Row;
  project?: Row;
  files: Row[];
};
export default function SalesPage({ user }: { user: User }) {
  const location = useLocation(),
    navigate = useNavigate();
  const key =
    location.pathname.split("/")[2] ??
    new URLSearchParams(location.search).get("project") ??
    "";
  const { data, error, loading, reload } = useRecord<SalesData>(async () => {
    const [customers, projects, rules, project, files] = await Promise.all([
      api<Row[]>("/sales/customers"),
      api<Row[]>("/sales/projects"),
      api<Row>("/sales/rules"),
      key ? api<Row>("/sales/projects/" + key) : undefined,
      key ? api<Row[]>("/attachments/project/" + key) : [],
    ]);
    return { customers, projects, rules, project, files };
  }, key);
  const [editor, setEditor] = useState<Editor>(),
    [csv, setCsv] = useState(false);
  const [search, setSearch] = useState(""),
    [notice, setNotice] = useState(""),
    [failure, setFailure] = useState("");
  const canWrite = ["sales", "admin"].includes(user.role);
  const saved = () => {
    setEditor(undefined);
    setCsv(false);
    setNotice("保存成功");
    setFailure("");
    reload();
  };
  async function action(fn: () => Promise<unknown>, refresh = true) {
    setFailure("");
    try {
      await fn();
      if (refresh) saved();
    } catch (e) {
      setFailure((e as Error).message);
    }
  }
  const p = data?.project;
  const customerModal = () =>
    setEditor({
      title: "新建客户",
      fields: [
        { name: "name", label: "客户名称" },
        { name: "contact", label: "联系人及电话", optional: true },
      ],
      submit: (v) => post("/sales/customers", v),
    });
  const projectModal = () =>
    setEditor({
      title: "新建项目",
      fields: [
        {
          name: "customer_id",
          label: "客户",
          type: "select",
          options: options(data!.customers, (r) => r.code + " · " + r.name),
        },
        { name: "name", label: "项目名称" },
        { name: "source", label: "询价来源" },
        { name: "delivery_location", label: "交付地点" },
        {
          name: "next_follow_up",
          label: "下次跟进日",
          type: "date",
          optional: true,
        },
      ],
      submit: async (v) => {
        const r = await post("/sales/projects", v);
        navigate("/sales/" + r.id);
      },
    });
  const ruleModal = () =>
    setEditor({
      title: "报价审批规则",
      initial: {
        margin: data!.rules.margin_bps / 100,
        term: data!.rules.term_days,
        floor: data!.rules.floor_cents / 100,
      },
      fields: [
        {
          name: "margin",
          label: "最低毛利率（%）",
          type: "number",
          precision: 2,
        },
        { name: "term", label: "最长账期（天）", type: "number" },
        {
          name: "floor",
          label: "苗木含税底价（元/株）",
          type: "number",
          precision: 2,
        },
      ],
      submit: (v) =>
        post(
          "/sales/rules",
          {
            term_days: v.term,
            floor_cents: cents(v.floor),
            margin_bps: cents(v.margin),
          },
          "PATCH",
        ),
    });
  return (
    <>
      <div className="page-heading">
        <div>
          {key && <Link to="/sales">返回客户项目</Link>}
          <h1>{p ? p.name : "客户与报价"}</h1>
        </div>
        <Space wrap>
          {!key && data && canWrite && (
            <>
              <Button onClick={customerModal}>新建客户</Button>
              <Button type="primary" onClick={projectModal}>
                新建项目
              </Button>
            </>
          )}
          {!key && data && user.role === "admin" && (
            <Button onClick={ruleModal}>审批规则</Button>
          )}
        </Space>
      </div>
      {loading && <Spin />}
      {(error || failure) && (
        <Alert
          type="error"
          message={error || failure}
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
      {!key && data && (
        <>
          <Input.Search
            aria-label="搜索客户与项目"
            placeholder="搜索客户、项目名称或编号"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Section title="项目">
            <Grid
              rows={data.projects.filter((r) =>
                [r.name, r.code, r.customer_name].some((s) =>
                  s.includes(search),
                ),
              )}
              columns={[
                {
                  title: "项目",
                  render: (_: unknown, r: Row) => (
                    <Link to={"/sales/" + r.id}>
                      {r.code} · {r.name}
                    </Link>
                  ),
                },
                textColumn("客户", "customer_name"),
                textColumn("负责人", "owner_name"),
                textColumn("交付地点", "delivery_location"),
                textColumn("下次跟进", "next_follow_up"),
              ]}
            />
          </Section>
          <Section title="客户">
            <Grid
              rows={data.customers.filter((r) =>
                [r.name, r.code].some((s) => s.includes(search)),
              )}
              columns={[
                textColumn("客户号", "code"),
                textColumn("客户名称", "name"),
                textColumn("联系方式", "contact"),
                ...(user.role === "admin"
                  ? [
                      {
                        title: "管理",
                        render: (_: unknown, r: Row) => (
                          <Button
                            onClick={() =>
                              action(async () => {
                                const users = await api<Row[]>("/accounts");
                                setEditor({
                                  title: "移交客户及项目",
                                  fields: [
                                    {
                                      name: "owner_id",
                                      label: "新负责人",
                                      type: "select",
                                      options: options(
                                        users.filter(
                                          (u) =>
                                            u.enabled &&
                                            ["admin", "sales"].includes(u.role),
                                        ),
                                        (u) => u.displayName,
                                      ),
                                    },
                                  ],
                                  submit: (v) =>
                                    post(
                                      "/sales/customers/" + r.id + "/owner",
                                      v,
                                    ),
                                });
                              }, false)
                            }
                          >
                            移交负责人
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </Section>
        </>
      )}
      {p && data && (
        <>
          <Space wrap>
            <Tag>{p.code}</Tag>
            <span>{p.customer_name}</span>
            <span>{p.delivery_location}</span>
            <span>来源 {p.source}</span>
          </Space>
          <Tabs
            items={[
              {
                key: "inquiries",
                label: "询价与配苗",
                children: (
                  <ProjectInquiry
                    p={p}
                    user={user}
                    files={data.files}
                    setEditor={setEditor}
                    action={action}
                    openCsv={() => setCsv(true)}
                  />
                ),
              },
              {
                key: "budgets",
                label: "报前测算",
                children: <BudgetComparison p={p} user={user} />,
              },
              {
                key: "quotes",
                label: "报价版本",
                children: (
                  <ProjectQuotes
                    p={p}
                    user={user}
                    setEditor={setEditor}
                    action={action}
                  />
                ),
              },
              {
                key: "follow",
                label: "跟进与订单",
                children: (
                  <>
                    <Section
                      title={
                        "跟进记录" +
                        (p.next_follow_up ? " · 下次 " + p.next_follow_up : "")
                      }
                      actions={
                        canWrite && (
                          <Button
                            onClick={() =>
                              setEditor({
                                title: "登记跟进",
                                fields: [
                                  {
                                    name: "note",
                                    label: "跟进内容",
                                    type: "area",
                                  },
                                  {
                                    name: "next_date",
                                    label: "下次跟进日",
                                    type: "date",
                                    optional: true,
                                  },
                                ],
                                submit: (v) =>
                                  post(
                                    "/sales/projects/" + key + "/followups",
                                    {
                                      ...v,
                                      followup_count: p.followups.length,
                                    },
                                  ),
                              })
                            }
                          >
                            登记跟进
                          </Button>
                        )
                      }
                    >
                      <Grid
                        rows={p.followups}
                        columns={[
                          textColumn("跟进人", "display_name"),
                          textColumn("内容", "note"),
                          textColumn("下次跟进", "next_date"),
                        ]}
                      />
                    </Section>
                    <Section title="关联订单">
                      <Grid
                        rows={p.orders}
                        columns={[
                          {
                            title: "订单号",
                            render: (_: unknown, r: Row) => (
                              <Link to={"/orders/" + r.id}>{r.code}</Link>
                            ),
                          },
                          {
                            title: "状态",
                            render: (_: unknown, r: Row) =>
                              ({
                                confirmed: "已确认",
                                adjusted: "已调整",
                                cancelled: "已取消",
                              })[r.status as string],
                          },
                        ]}
                      />
                    </Section>
                  </>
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
          onSaved={saved}
        />
      )}
      {csv && (
        <CsvImport
          project={key}
          onClose={() => setCsv(false)}
          onSaved={saved}
        />
      )}
    </>
  );
}
