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
import { Link, useParams } from "react-router-dom";
import { User } from "../../app/api";
import {
  DocLink,
  Entry,
  Feedback,
  Mutation,
  Row,
  operations,
  opt,
  post,
  states,
  today,
  upload,
  useLoad,
  yuan,
} from "../../shared/record-forms";
import { shipmentForm } from "./shipment-form";
function ShipmentPhotos({
  id,
  edit,
  attach,
  revision,
}: {
  id: string;
  edit: boolean;
  revision: number;
  attach: () => void;
}) {
  const files = useLoad<Row[]>(
    "/attachments/shipment-photo/" + id + "?revision=" + revision,
  );
  return (
    <Space wrap>
      <Feedback {...files} />
      {files.data?.map((f) => (
        <DocLink key={f.id} id={f.id} name={f.filename} />
      ))}
      {edit && (
        <Button size="small" onClick={attach}>
          上传出圃照片
        </Button>
      )}
    </Space>
  );
}
export default function FulfillmentPage({ user }: { user: User }) {
  const { id } = useParams(),
    orders = useLoad<Row[]>("/orders"),
    data = useLoad<Row>(id ? "/fulfillment/orders/" + id : null),
    edit = ["admin", "nursery"].includes(user.role);
  const finance = useLoad<Row>(
    id && ["finance", "admin"].includes(user.role)
      ? "/finance/orders/" + id
      : null,
  );
  const plots = useLoad<Row[]>(id && edit ? "/inventory/plots" : null),
    batches = useLoad<Row[]>(id && edit ? "/inventory/batches" : null);
  const [action, setAction] = useState<Mutation | null>(null),
    [notice, setNotice] = useState(""),
    [filter, setFilter] = useState(""),
    [search, setSearch] = useState(""),
    [rev, setRev] = useState(0);
  const d = data.data,
    version = d?.order.version;
  function ship() {
    if (id && d) setAction(shipmentForm(id, version, d.allocations));
  }
  function confirm(line: Row, accept: boolean) {
    const limit = accept ? line.received : line.quantity,
      when = (v: Row) => Number(v.quantity) < limit;
    setAction({
      title: accept ? "登记验收" : "登记签收",
      initial: { date: today(), quantity: limit, person: user.displayName },
      fields: [
        { key: "date", label: accept ? "验收日期" : "签收日期", type: "date" },
        { key: "person", label: accept ? "验收人" : "签收人" },
        {
          key: "quantity",
          label: accept ? "验收合格量（株）" : "签收量（株）",
          type: "number",
          min: 0,
          max: limit,
        },
        { key: "file", label: "现场凭证", type: "file" },
        { key: "reason", label: accept ? "拒收原因" : "少收原因", show: when },
        { key: "responsible", label: "差异责任人", show: when },
        { key: "dueDate", label: "处理期限", type: "date", show: when },
      ],
      submit: async (v, k) =>
        post(
          "/fulfillment/lines/" +
            line.id +
            "/" +
            (accept ? "accept" : "receive"),
          {
            version,
            quantity: v.quantity,
            date: v.date,
            person: v.person,
            proofId: await upload(v.file, "acceptance-proof", line.id),
            difference: when(v)
              ? {
                  reason: v.reason,
                  responsible: v.responsible,
                  dueDate: v.dueDate,
                }
              : undefined,
          },
          k,
        ),
    });
  }
  function handle(i: Row, op: string) {
    setAction({
      title: operations[op],
      initial: { quantity: 1, deliveryDate: today() },
      fields: [
        ...(op !== "close"
          ? [
              {
                key: "quantity",
                label: "处理数量（株）",
                type: "number" as const,
                min: 1,
                max: i.quantity,
              },
            ]
          : []),
        ...(op === "replace"
          ? [
              {
                key: "batchId",
                label: "补发批次",
                type: "select" as const,
                options: (batches.data ?? []).map((b) => ({
                  value: b.id,
                  label:
                    b.code +
                    " · " +
                    b.species +
                    " · 可承诺 " +
                    b.available +
                    " 株",
                })),
              },
              { key: "deliveryDate", label: "补发交期", type: "date" as const },
            ]
          : []),
        ...(op === "return"
          ? [
              {
                key: "plotId",
                label: "退回待检地块",
                type: "select" as const,
                options: (plots.data ?? []).map((p) => ({
                  value: p.id,
                  label: p.name,
                })),
              },
            ]
          : []),
        ...(op === "discount"
          ? [
              {
                key: "milestoneId",
                label: "冲减付款节点",
                type: "select" as const,
                options: (finance.data?.nodes ?? []).map((n: Row) => ({
                  value: n.id,
                  label: n.label + " · 未收 " + yuan(n.balance_cents),
                })),
              },
              {
                key: "amount",
                label: "客户确认的折让金额（元）",
                type: "number" as const,
                step: 0.01,
                min: 0.01,
              },
            ]
          : []),
        { key: "reason", label: "处理原因或确认依据", type: "textarea" },
      ],
      submit: (v, k) =>
        post(
          "/fulfillment/issues/" + i.id + "/actions",
          {
            ...v,
            version,
            action: op,
            discountCents: v.amount ? Math.round(v.amount * 100) : undefined,
          },
          k,
        ),
    });
  }
  return (
    <section>
      <Typography.Title level={2}>订单交付</Typography.Title>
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
          <Link to="/fulfillment">返回交付列表</Link>
          <Feedback {...data} />
          {d && (
            <>
              <Card title={d.order.code}>
                <Space direction="vertical">
                  <strong>{d.order.project_name}</strong>
                  <span>
                    交付地 {d.order.delivery_location} · 约定{" "}
                    {d.order.delivery_date}
                  </span>
                  <Space wrap>
                    {[
                      ["实发", "quantity"],
                      ["签收", "received"],
                      ["合格", "accepted"],
                    ].map(([label, k]) => (
                      <span key={k}>
                        {label}{" "}
                        <strong>
                          {d.lines.reduce(
                            (s: number, l: Row) => s + Number(l[k] ?? 0),
                            0,
                          )}
                        </strong>{" "}
                        株
                      </span>
                    ))}
                  </Space>
                  {user.role !== "nursery" && (
                    <Link to={"/orders/" + id}>合同与订单分配</Link>
                  )}
                </Space>
              </Card>
              <Card title="挖装清单">
                <List
                  dataSource={d.allocations}
                  renderItem={(a: Row) => (
                    <List.Item>
                      <div>
                        <Link to={"/inventory/" + a.batch_id}>
                          {a.batch_code}
                        </Link>{" "}
                        · {a.plot_name} · {a.specification} · 计划到场{" "}
                        {a.planned_arrival_on}
                        <div>
                          {a.issue_id ? "补发" : "合同苗"} · 待发{" "}
                          {a.quantity - a.shipped} 株
                        </div>
                      </div>
                    </List.Item>
                  )}
                />
                {edit &&
                  d.allocations.some((a: Row) => a.quantity > a.shipped) && (
                    <Button type="primary" onClick={ship}>
                      登记车次出圃
                    </Button>
                  )}
              </Card>
              <Card title="车次与验收">
                <Select
                  aria-label="签收状态筛选"
                  value={filter}
                  onChange={setFilter}
                  options={opt({
                    "": "全部车次行",
                    receive: "待签收",
                    accept: "待验收",
                    done: "已验收",
                  })}
                />
                {!d.shipments.length && <Empty description="尚无车次" />}
                {d.shipments.map((s: Row) => {
                  const lines = d.lines.filter(
                    (l: Row) =>
                      l.shipment_id === s.id &&
                      (!filter ||
                        (filter === "receive" && l.received === null) ||
                        (filter === "accept" &&
                          l.received !== null &&
                          l.accepted === null) ||
                        (filter === "done" && l.accepted !== null)),
                  );
                  return (
                    lines.length > 0 && (
                      <Card
                        size="small"
                        key={s.id}
                        title={s.code + " · " + s.vehicle}
                        style={{ marginTop: 12 }}
                      >
                        <div>
                          {s.ship_date} · 随车资料 {s.documents}
                        </div>
                        <ShipmentPhotos
                          id={s.id}
                          revision={rev}
                          edit={edit}
                          attach={() =>
                            setAction({
                              title: "上传车次照片",
                              fields: [
                                {
                                  key: "file",
                                  label: "出圃照片",
                                  type: "file",
                                },
                              ],
                              submit: async (v) => ({
                                id: await upload(
                                  v.file,
                                  "shipment-photo",
                                  s.id,
                                ),
                              }),
                            })
                          }
                        />
                        <List
                          dataSource={lines}
                          renderItem={(l: Row) => (
                            <List.Item>
                              <Space direction="vertical" size={3}>
                                <strong>
                                  {l.batch_code} · 实发 {l.quantity} 株
                                </strong>
                                {l.actual_root_ball_cm != null && (
                                  <span>
                                    出圃实测最小土球直径 {l.actual_root_ball_cm}{" "}
                                    cm
                                  </span>
                                )}
                                <span>
                                  {l.received === null
                                    ? "待签收"
                                    : `签收 ${l.received} 株 · ${l.receiver} · ${l.received_on}`}
                                </span>
                                <DocLink id={l.receipt_proof} name="签收凭证" />
                                <span>
                                  {l.accepted === null
                                    ? "待验收"
                                    : `合格 ${l.accepted} 株 · ${l.inspector} · ${l.accepted_on}`}
                                </span>
                                <DocLink
                                  id={l.acceptance_proof}
                                  name="验收凭证"
                                />
                                {edit && l.accepted === null && (
                                  <Button
                                    onClick={() =>
                                      confirm(l, l.received !== null)
                                    }
                                  >
                                    {l.received === null
                                      ? "登记签收"
                                      : "登记验收"}
                                  </Button>
                                )}
                              </Space>
                            </List.Item>
                          )}
                        />
                      </Card>
                    )
                  );
                })}
              </Card>
              <Card title="交付差异">
                <List
                  dataSource={d.issues}
                  locale={{ emptyText: "暂无已确认差异" }}
                  renderItem={(i: Row) => (
                    <List.Item>
                      <Space direction="vertical">
                        <strong>
                          {i.kind === "short" ? "少收" : "拒收"} {i.quantity} 株
                          · {states[i.status]}
                        </strong>
                        <span>
                          {i.shipment_code} · {i.batch_code} · {i.reason}
                        </span>
                        <span>
                          责任人 {i.responsible} · 期限 {i.due_date} · 补发合格{" "}
                          {i.credited} 株 · 退回 {i.returned} 株
                        </span>
                        {i.status === "open" && (
                          <Space wrap>
                            {edit && (
                              <>
                                <Button onClick={() => handle(i, "replace")}>
                                  分配补发
                                </Button>
                                {i.kind === "rejected" && (
                                  <Button onClick={() => handle(i, "return")}>
                                    登记退回
                                  </Button>
                                )}
                                <Button onClick={() => handle(i, "close")}>
                                  关闭工单
                                </Button>
                              </>
                            )}
                            {["finance", "admin"].includes(user.role) && (
                              <Button onClick={() => handle(i, "discount")}>
                                登记折让
                              </Button>
                            )}
                          </Space>
                        )}
                        {d.actions
                          .filter((a: Row) => a.issue_id === i.id)
                          .map((a: Row) => (
                            <span key={a.id}>
                              {operations[a.action]} · {a.quantity} 株 ·{" "}
                              {a.reason}{" "}
                              {a.action === "discount" &&
                                a.discount_cents &&
                                yuan(a.discount_cents)}
                              {a.action === "return" && (
                                <Link to={"/inventory/" + a.related_id}>
                                  {" "}
                                  查看待检批次
                                </Link>
                              )}
                            </span>
                          ))}
                      </Space>
                    </List.Item>
                  )}
                />
              </Card>
            </>
          )}
        </>
      ) : (
        <>
          <Input
            aria-label="搜索交付订单"
            placeholder="搜索订单、项目或交付地点"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Feedback {...orders} />
          <List
            pagination={{ pageSize: 10 }}
            dataSource={(orders.data ?? []).filter(
              (o) =>
                o.status !== "cancelled" &&
                (o.code + o.project_name + o.delivery_location).includes(
                  search,
                ),
            )}
            renderItem={(o) => (
              <List.Item>
                <Space direction="vertical">
                  <Link to={"/fulfillment/" + o.id}>
                    {o.code} · {o.project_name}
                  </Link>
                  <span>
                    交付日期 {o.delivery_date} · {o.delivery_location}
                  </span>
                </Space>
              </List.Item>
            )}
          />
        </>
      )}
      {action && (
        <Entry
          action={action}
          close={() => {
            setAction(null);
            data.reload();
          }}
          saved={() => {
            setNotice("已保存");
            setAction(null);
            data.reload();
            orders.reload();
            batches.reload();
            finance.reload();
            setRev((n) => n + 1);
          }}
        />
      )}
    </section>
  );
}
