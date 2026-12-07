import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  List,
  Select,
  Space,
  Typography,
} from "antd";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { User } from "../../app/api";
import {
  DocLink,
  Entry,
  Feedback,
  Mutation,
  Row,
  opt,
  post,
  stamp,
  states,
  upload,
  useLoad,
  yuan,
} from "../../shared/record-forms";
import {
  demandSpecification,
  measuredSpecification,
} from "../../shared/tree-specifications";
import { confirmationForm } from "./confirmation-form";
export default function OrdersPage({ user }: { user: User }) {
  const { id } = useParams(),
    nav = useNavigate(),
    manage = ["admin", "sales"].includes(user.role);
  const orders = useLoad<Row[]>("/orders"),
    detail = useLoad<Row>(id ? "/orders/" + id : null),
    options = useLoad<Row>(manage && !id ? "/orders/options" : null);
  const batches = useLoad<Row[]>(manage && !id ? "/inventory/batches" : null),
    reservations = useLoad<Row[]>(
      ["admin", "sales", "boss"].includes(user.role) && !id
        ? "/orders/reservations"
        : null,
    );
  const files = useLoad<Row[]>(id ? "/attachments/contract/" + id : null);
  const [action, setAction] = useState<Mutation | null>(null),
    [notice, setNotice] = useState(""),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("");
  const d = detail.data,
    allBatches = batches.data ?? [],
    held = reservations.data ?? [];
  const batchOptions = allBatches.map((b) => ({
    value: b.id,
    label: `${b.code} · ${b.species} ${measuredSpecification(b)} · 可承诺 ${b.available} 株`,
  }));
  function reserve() {
    setAction({
      title: "批次预留",
      fields: [
        {
          key: "inquiryLineId",
          label: "已确认需求行",
          type: "select",
          options: (options.data?.inquiries ?? []).map((l: Row) => ({
            value: l.id,
            label: `${l.project_code} · ${l.species} ${demandSpecification(l)} · ${l.quantity} 株`,
          })),
        },
        {
          key: "batchId",
          label: "批次",
          type: "select",
          options: batchOptions,
        },
        { key: "quantity", label: "预留数量（株）", type: "number", min: 1 },
        {
          key: "expiresAt",
          label: "到期时间（北京时间）",
          type: "datetime-local",
        },
      ],
      submit: (v, k) =>
        post(
          "/orders/reservations",
          { ...v, expiresAt: v.expiresAt + ":00+08:00" },
          k,
        ),
    });
  }
  function create() {
    setAction(confirmationForm(options.data?.quotes ?? [], held, batchOptions));
  }
  function adjust(a: Row) {
    setAction({
      title: "调整未发锁定",
      initial: { quantity: a.quantity },
      fields: [
        {
          key: "quantity",
          label: "调整后总量（株），含已发 " + a.shipped + " 株",
          type: "number",
          min: a.shipped,
        },
        { key: "reason", label: "调整依据" },
      ],
      submit: (v, k) =>
        post(
          "/orders/" + id + "/adjust",
          {
            version: d!.order.version,
            reason: v.reason,
            allocations: [{ allocationId: a.id, quantity: v.quantity }],
          },
          k,
        ),
    });
  }
  return (
    <section>
      <Typography.Title level={2}>订单与锁苗</Typography.Title>
      {notice && (
        <Alert
          type="success"
          showIcon
          message={notice}
          closable
          onClose={() => setNotice("")}
        />
      )}
      {id ? (
        <>
          <Link to="/orders">返回订单列表</Link>
          <Feedback {...detail} />
          {d && (
            <>
              <Card title={d.order.code}>
                <Space direction="vertical">
                  <strong>
                    {d.order.project_name} · {states[d.order.status]}
                  </strong>
                  <span>
                    合同依据 {d.order.contract_ref} · 客户确认{" "}
                    {d.order.customer_confirmation}
                  </span>
                  <span>
                    交期 {d.order.delivery_date} · {d.order.delivery_location}
                  </span>
                  <Space wrap>
                    {user.role !== "finance" && (
                      <Link to={"/sales/" + d.order.project_id}>
                        查看项目与报价
                      </Link>
                    )}
                    <Link to={"/fulfillment/" + id}>查看车次与验收</Link>
                    {["admin", "boss", "finance"].includes(user.role) && (
                      <Link to={"/finance/" + id}>查询应收与成本</Link>
                    )}
                    {manage && d.order.status !== "cancelled" && (
                      <Button
                        danger
                        onClick={() =>
                          setAction({
                            title: "取消未发订单",
                            fields: [{ key: "reason", label: "取消原因" }],
                            submit: (v, k) =>
                              post(
                                "/orders/" + id + "/adjust",
                                {
                                  ...v,
                                  version: d.order.version,
                                  cancel: true,
                                },
                                k,
                              ),
                          })
                        }
                      >
                        取消订单
                      </Button>
                    )}
                  </Space>
                </Space>
              </Card>
              <Card title="合同附件">
                <Feedback {...files} />
                {files.data?.map((f) => (
                  <div key={f.id}>
                    <DocLink id={f.id} name={f.filename} />
                  </div>
                ))}
                {manage && (
                  <Button
                    onClick={() =>
                      setAction({
                        title: "上传合同",
                        fields: [
                          { key: "file", label: "合同文件", type: "file" },
                        ],
                        submit: async (v) => ({
                          id: await upload(v.file, "contract", id),
                        }),
                      })
                    }
                  >
                    上传合同
                  </Button>
                )}
              </Card>
              <Card title="明细与分配">
                {d.lines.map((l: Row) => (
                  <div key={l.id}>
                    <strong>
                      {l.description} · {l.quantity} 株 · 计划到场{" "}
                      {l.planned_arrival_on}
                    </strong>
                    <List
                      dataSource={d.allocations.filter(
                        (a: Row) => a.order_line_id === l.id,
                      )}
                      renderItem={(a: Row) => (
                        <List.Item>
                          <Space wrap>
                            <Link to={"/inventory/" + a.batch_id}>
                              {a.batch_code}
                            </Link>
                            <span>
                              {a.plot_name} · {a.issue_id ? "补发" : "正式锁定"}{" "}
                              {a.quantity} 株，已发 {a.shipped} 株
                            </span>
                            {manage &&
                              !a.issue_id &&
                              d.order.status !== "cancelled" && (
                                <Button size="small" onClick={() => adjust(a)}>
                                  调整数量
                                </Button>
                              )}
                          </Space>
                        </List.Item>
                      )}
                    />
                  </div>
                ))}
              </Card>
              <Card title="合同付款节点">
                {d.milestones.map((m: Row) => (
                  <p key={m.id}>
                    {m.name} · {yuan(m.amount_cents)} · 到期 {m.due_date} ·{" "}
                    {m.triggered_at ? "已触发" : "待触发"}
                  </p>
                ))}
              </Card>
            </>
          )}
        </>
      ) : (
        <>
          <Space wrap>
            <Input
              placeholder="搜索订单或项目"
              aria-label="搜索订单或项目"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              aria-label="订单状态"
              value={status}
              options={opt({
                "": "全部订单",
                confirmed: "已确认",
                adjusted: "已调整",
                cancelled: "已取消",
              })}
              onChange={setStatus}
            />
            {manage && (
              <>
                <Button type="primary" onClick={create}>
                  确认订单
                </Button>
                <Button onClick={reserve}>预留苗木</Button>
              </>
            )}
          </Space>
          <Feedback {...orders} />
          <Feedback {...options} />
          <Feedback {...batches} />
          <List
            pagination={{ pageSize: 10 }}
            dataSource={(orders.data ?? []).filter(
              (o) =>
                (o.code + o.project_code + o.project_name).includes(search) &&
                (!status || o.status === status),
            )}
            locale={{ emptyText: <Empty description="暂无订单" /> }}
            renderItem={(o) => (
              <List.Item>
                <Space direction="vertical" size={1}>
                  <Link to={"/orders/" + o.id}>
                    {o.code} · {o.project_name}
                  </Link>
                  <span>
                    {states[o.status]} · 约定交付 {o.delivery_date}
                  </span>
                </Space>
              </List.Item>
            )}
          />
          {["sales", "admin", "boss"].includes(user.role) && (
            <Card title="批次预留">
              <Feedback {...reservations} />
              <List
                pagination={{ pageSize: 8 }}
                dataSource={held}
                renderItem={(h) => (
                  <List.Item>
                    <Space wrap>
                      <span>
                        {h.project_code} · {h.batch_code} · {h.quantity} 株 ·{" "}
                        {states[h.status]} · 到期 {stamp(h.expires_at)}
                      </span>
                      {h.status === "active" && manage && (
                        <Button
                          size="small"
                          onClick={() =>
                            setAction({
                              title: "取消预留",
                              fields: [{ key: "reason", label: "取消原因" }],
                              submit: (v, k) =>
                                post(
                                  "/orders/reservations/" + h.id + "/cancel",
                                  v,
                                  k,
                                ),
                            })
                          }
                        >
                          取消预留
                        </Button>
                      )}
                    </Space>
                  </List.Item>
                )}
              />
            </Card>
          )}
        </>
      )}
      {action && (
        <Entry
          action={action}
          close={() => {
            setAction(null);
            detail.reload();
            reservations.reload();
          }}
          saved={(r) => {
            setNotice("已保存");
            setAction(null);
            orders.reload();
            detail.reload();
            batches.reload();
            reservations.reload();
            options.reload();
            files.reload();
            if (action.title === "确认订单和锁苗") nav("/orders/" + r.id);
          }}
        />
      )}
    </section>
  );
}
