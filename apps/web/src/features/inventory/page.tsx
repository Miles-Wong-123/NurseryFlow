import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  List,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { User } from "../../app/api";
import {
  DocLink,
  Entry,
  Feedback,
  Field,
  Mutation,
  Row,
  basis,
  operations,
  opt,
  post,
  stamp,
  today,
  upload,
  useLoad,
  yuan,
} from "../../shared/record-forms";
import {
  demandSpecification,
  measuredSpecification,
} from "../../shared/tree-specifications";

export default function InventoryPage({ user }: { user: User }) {
  const { id } = useParams(),
    nav = useNavigate(),
    [search, setSearch] = useState(""),
    [state, setState] = useState(""),
    [delivery, setDelivery] = useState("");
  const plots = useLoad<Row[]>("/inventory/plots"),
    batches = useLoad<Row[]>(
      "/inventory/batches?" +
        new URLSearchParams({ search, state, deliveryDate: delivery }),
    ),
    detail = useLoad<Row>(id ? "/inventory/batches/" + id : null);
  const [action, setAction] = useState<Mutation | null>(null),
    [notice, setNotice] = useState("");
  const edit = ["admin", "nursery"].includes(user.role),
    plotOptions = (plots.data ?? []).map((p) => ({
      value: p.id,
      label: p.name + " · " + p.code,
    }));
  const b = detail.data?.batch;
  const [params] = useSearchParams();
  const taskId = params.get("task") ?? undefined;
  const tasks = useLoad<Row[]>(
    ["admin", "nursery", "boss"].includes(user.role)
      ? "/inventory/remeasurements"
      : null,
  );
  const task = tasks.data?.find((t) => t.id === taskId);
  function start(a: Mutation) {
    setNotice("");
    setAction(a);
  }
  function createPlot() {
    start({
      title: "登记地块",
      fields: [
        { key: "name", label: "地块名称" },
        { key: "location", label: "位置" },
        { key: "manager", label: "负责人" },
      ],
      submit: (v, k) => post("/inventory/plots", v, k),
    });
  }
  function createBatch() {
    start({
      title: "登记批次",
      initial: {
        plantedOn: today(),
        readyDate: today(),
        manager: user.displayName,
      },
      fields: [
        {
          key: "plotId",
          label: "所属地块",
          type: "select",
          options: plotOptions,
        },
        { key: "species", label: "树种" },
        { key: "source", label: "苗木来源" },
        { key: "plantedOn", label: "种植日期", type: "date" },
        { key: "manager", label: "负责人" },
        { key: "readyDate", label: "预计出圃日期", type: "date" },
        { key: "onHand", label: "在圃数量（株）", type: "number", min: 1 },
        ...(user.role === "admin"
          ? [
              {
                key: "cost",
                label: "单位成本（元）",
                type: "number",
                step: 0.01,
                required: false,
              } as Field,
            ]
          : []),
      ],
      submit: (v, k) =>
        post(
          "/inventory/batches",
          {
            ...v,
            unitCostCents:
              v.cost == null ? undefined : Math.round(v.cost * 100),
          },
          k,
        ),
    });
  }
  function measure() {
    start({
      title: "现场复测",
      initial: {
        measuredOn: today(),
        photoTakenOn: today(),
        diameterBasis: task?.measurement ?? b.diameter_basis ?? "dbh",
        diameter: b.diameter,
        diameterMax: b.diameter_max,
        crownMinM: b.crown_min_m,
        crownMaxM: b.crown_max_m,
        heightMinM: b.height_min_m,
        plannedRootBallCm: b.planned_root_ball_cm,
        unit: task?.unit ?? b.unit ?? "cm",
        treeShape: b.tree_shape,
        observedQuantity: b.on_hand,
        qualified: b.qualified,
      },
      fields: [
        { key: "measuredOn", label: "实测日期", type: "date" },
        {
          key: "observedQuantity",
          label: "测量数量（株）",
          type: "number",
          min: 1,
          max: b.on_hand,
        },
        {
          key: "qualified",
          label: "合格数量（株）",
          type: "number",
          max: b.on_hand,
        },
        {
          key: "diameterBasis",
          label: "测量口径",
          type: "select",
          options: opt(basis),
        },
        {
          key: "diameter",
          label: "实测规格值（范围填下限）",
          type: "number",
          min: 0.01,
          step: 0.01,
        },
        {
          key: "unit",
          label: "规格单位",
          type: "select",
          options: opt({ cm: "厘米（cm）", m: "米（m）" }),
        },
        {
          key: "diameterMax",
          label: "实测规格上限（单值可留空）",
          type: "number",
          step: 0.01,
          min: 0.01,
          required: false,
        },
        {
          key: "crownMinM",
          label: "冠幅下限（m）",
          type: "number",
          step: 0.01,
          min: 0.01,
          required: task?.min_crown_m != null,
        },
        {
          key: "crownMaxM",
          label: "冠幅上限（m）",
          type: "number",
          step: 0.01,
          min: 0.01,
          required: false,
        },
        {
          key: "heightMinM",
          label: "最低株高（m）",
          type: "number",
          step: 0.01,
          min: 0.01,
          required: task?.min_height_m != null,
        },
        {
          key: "plannedRootBallCm",
          label: "计划起挖土球直径（cm）",
          type: "number",
          step: 0.1,
          min: 0.1,
          required: task?.min_root_ball_cm != null,
        },
        { key: "treeShape", label: "树形" },
        {
          key: "file",
          label: "现场照片",
          type: "file",
          required: Boolean(task?.tree_shape),
        },
        {
          key: "photoTakenOn",
          label: "拍摄日期",
          type: "date",
          show: (v) => !!v.file,
        },
      ],
      submit: async (v, k) => {
        const { file, ...rest } = v;
        return post(
          "/inventory/batches/" + id + "/measurements",
          {
            ...rest,
            version: b.version,
            taskId,
            photoId: await upload(file, "batch-photo", b.id),
          },
          k,
        );
      },
    });
  }
  function movement() {
    const transfer = (v: Row) => ["split", "transplant"].includes(v.action),
      reduce = (v: Row) => v.action === "loss" || transfer(v);
    start({
      title: "登记库存变动",
      initial: { action: "loss" },
      fields: [
        {
          key: "action",
          label: "操作",
          type: "select",
          options: opt(
            Object.fromEntries(
              [
                "loss",
                "count",
                "split",
                "transplant",
                b.paused ? "resume" : "pause",
              ].map((a) => [a, operations[a]]),
            ),
          ),
        },
        {
          key: "quantity",
          label: "实物变动量（株）",
          type: "number",
          min: 1,
          show: reduce,
        },
        {
          key: "qualifiedQuantity",
          label: "其中合格量（株）",
          type: "number",
          show: reduce,
        },
        {
          key: "onHand",
          label: "盘点后在圃（株）",
          type: "number",
          show: (v) => v.action === "count",
        },
        {
          key: "qualified",
          label: "盘点后合格（株）",
          type: "number",
          show: (v) => v.action === "count",
        },
        {
          key: "targetPlotId",
          label: "目标地块",
          type: "select",
          options: plotOptions,
          show: transfer,
        },
        { key: "reason", label: "变动原因", type: "textarea" },
      ],
      submit: (v, k) =>
        post(
          "/inventory/batches/" + id + "/movements",
          { ...v, version: b.version },
          k,
        ),
    });
  }
  const metrics = (r: Row) => (
    <Space wrap size={[12, 4]}>
      {[
        ["在圃", r.on_hand],
        ["合格", r.qualified],
        ["预留", r.reserved],
        ["锁定", r.locked],
        ["可承诺", r.available],
      ].map(([label, n]) => (
        <span key={label}>
          {label} <strong>{n}</strong> 株
        </span>
      ))}
    </Space>
  );
  return (
    <section>
      <Typography.Title level={2}>苗圃库存</Typography.Title>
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
          <Link to="/inventory">返回批次列表</Link>
          <Feedback {...detail} />
          {b && (
            <>
              <Card title={b.species + " · " + b.code}>
                <Space direction="vertical">
                  {metrics(b)}
                  <span>
                    {b.plot_name} · {b.manager} · 来源 {b.source}
                  </span>
                  <span>
                    种植 {b.planted_on}　预计出圃 {b.ready_date}
                  </span>
                  <span>
                    {b.paused
                      ? "已暂停供苗"
                      : b.measurement_valid
                        ? "实测有效"
                        : "待复测"}{" "}
                    · 缺口 {b.shortfall} 株
                  </span>
                  {["admin", "finance", "boss"].includes(user.role) && (
                    <Space wrap>
                      <span>
                        {b.cost_confirmed
                          ? "单位直接成本 " + yuan(b.unit_cost_cents)
                          : "单位直接成本待确认"}
                      </span>
                      {user.role !== "boss" && (
                        <Button
                          onClick={() =>
                            start({
                              title: "确认批次单位成本",
                              initial: {
                                cost: b.cost_confirmed
                                  ? Number(b.unit_cost_cents) / 100
                                  : undefined,
                              },
                              fields: [
                                {
                                  key: "cost",
                                  label: "单位直接成本（元/株）",
                                  type: "number",
                                  step: 0.01,
                                  min: 0,
                                },
                                { key: "basis", label: "成本凭证或归集依据" },
                              ],
                              submit: (v, k) =>
                                post(
                                  "/inventory/batches/" + b.id + "/cost",
                                  {
                                    version: b.version,
                                    unitCostCents: Math.round(v.cost * 100),
                                    basis: v.basis,
                                  },
                                  k,
                                ),
                            })
                          }
                        >
                          登记单位成本
                        </Button>
                      )}
                    </Space>
                  )}
                  {b.parent_id && (
                    <Link to={"/inventory/" + b.parent_id}>查看来源批次</Link>
                  )}
                  {task && (
                    <span>
                      销售请求复测 · {task.project_code} ·{" "}
                      {demandSpecification(task)}
                    </span>
                  )}
                  {edit && (
                    <Space wrap>
                      <Button type="primary" onClick={measure}>
                        现场复测
                      </Button>
                      <Button onClick={movement}>库存变动</Button>
                    </Space>
                  )}
                </Space>
              </Card>
              {detail.data!.affectedOrders.length > 0 && (
                <Card title="受损耗影响的订单">
                  {detail.data!.affectedOrders.map((o: Row) => (
                    <Link
                      key={o.id}
                      to={
                        (user.role === "nursery"
                          ? "/fulfillment/"
                          : "/orders/") + o.id
                      }
                    >
                      {o.code}{" "}
                    </Link>
                  ))}
                </Card>
              )}
              <Card title="关联订单">
                <List
                  dataSource={detail.data!.orders}
                  locale={{ emptyText: "尚未分配到订单" }}
                  renderItem={(o: Row) => (
                    <List.Item>
                      <Space wrap>
                        <Link
                          to={
                            (user.role === "nursery"
                              ? "/fulfillment/"
                              : "/orders/") + o.id
                          }
                        >
                          {o.code}
                        </Link>
                        <span>
                          计划 {o.allocated} 株，已发 {o.shipped} 株
                        </span>
                      </Space>
                    </List.Item>
                  )}
                />
              </Card>
              <Card title="历次实测">
                <List
                  dataSource={detail.data!.measurements}
                  locale={{ emptyText: "尚未登记实测" }}
                  renderItem={(m: Row) => (
                    <List.Item>
                      <Space direction="vertical" size={2}>
                        <strong>
                          {m.measured_on} · {measuredSpecification(m)}
                        </strong>
                        <span>
                          实测 {m.observed_quantity} 株，合格 {m.qualified} 株 ·{" "}
                          {m.operator_name ?? "初始化"}
                        </span>
                        {m.photo_id && (
                          <DocLink
                            id={m.photo_id}
                            name={"现场照片 · " + m.photo_taken_on}
                          />
                        )}
                      </Space>
                    </List.Item>
                  )}
                />
              </Card>
              <Card title="库存流水">
                <List
                  dataSource={detail.data!.ledger}
                  pagination={{ pageSize: 8 }}
                  renderItem={(m: Row) => (
                    <List.Item>
                      <div>
                        <strong>{operations[m.action] ?? m.action}</strong> ·{" "}
                        {stamp(m.created_at)} · {m.operator_name ?? "系统"}
                        <div>
                          在圃 {m.on_hand_delta} 株，合格 {m.qualified_delta} 株
                          · {m.reason}
                        </div>
                        {m.related_batch_id && (
                          <Link to={"/inventory/" + m.related_batch_id}>
                            关联批次
                          </Link>
                        )}
                      </div>
                    </List.Item>
                  )}
                />
              </Card>
            </>
          )}
        </>
      ) : (
        <>
          <Space wrap>
            <Input
              aria-label="搜索批次、地块或树种"
              placeholder="搜索批次、地块或树种"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              aria-label="库存状态"
              value={state}
              options={opt({
                "": "全部状态",
                retest: "待复测",
                shortfall: "占用缺口",
                paused: "已暂停",
              })}
              onChange={setState}
            />
            <label>
              按交期查询{" "}
              <input
                type="date"
                value={delivery}
                onChange={(e) => setDelivery(e.target.value)}
              />
            </label>
            {edit && (
              <>
                <Button type="primary" onClick={createBatch}>
                  登记批次
                </Button>
                <Button onClick={createPlot}>新增地块</Button>
              </>
            )}
            {user.role === "admin" && (
              <Button
                onClick={() =>
                  start({
                    title: "复测有效期",
                    fields: [
                      {
                        key: "measurementDays",
                        label: "有效天数",
                        type: "number",
                        min: 1,
                        max: 730,
                      },
                    ],
                    submit: (v, k) => post("/inventory/settings", v, k),
                  })
                }
              >
                设置有效期
              </Button>
            )}
          </Space>
          <Feedback {...plots} />
          <Feedback {...batches} />
          {batches.data && (
            <List
              dataSource={batches.data}
              pagination={{ pageSize: 12 }}
              locale={{ emptyText: <Empty description="没有符合条件的批次" /> }}
              renderItem={(r) => (
                <List.Item>
                  <Card style={{ width: "100%" }}>
                    <Space direction="vertical">
                      <Link to={"/inventory/" + r.id}>
                        <strong>
                          {r.species} · {r.code}
                        </strong>
                      </Link>
                      <span>
                        {r.plot_name} · {measuredSpecification(r) || "待测"}{" "}
                        <Tag>
                          {r.paused
                            ? "暂停"
                            : r.measurement_valid
                              ? "实测有效"
                              : "待复测"}
                        </Tag>
                      </span>
                      {metrics(r)}
                    </Space>
                  </Card>
                </List.Item>
              )}
            />
          )}
          {tasks.data && (
            <Card title="销售请求复测">
              <List
                dataSource={tasks.data}
                locale={{ emptyText: "暂无待复测请求" }}
                renderItem={(t) => (
                  <List.Item>
                    <Space direction="vertical">
                      <strong>
                        {t.project_code} · {t.species} ·{" "}
                        {demandSpecification(t)}
                      </strong>
                      <span>
                        {t.tree_shape
                          ? t.tree_shape + "（需照片）"
                          : "不指定树形"}{" "}
                        · 需求 {t.quantity} 株 · 交期 {t.delivery_date}
                      </span>
                      <Select
                        aria-label="选择批次复测"
                        placeholder="选择批次复测"
                        style={{ minWidth: 180 }}
                        options={(batches.data ?? [])
                          .filter((b) => b.species === t.species)
                          .map((b) => ({
                            value: b.id,
                            label: b.code + " · " + b.plot_name,
                          }))}
                        onChange={(batch) =>
                          nav("/inventory/" + batch + "?task=" + t.id)
                        }
                      />
                    </Space>
                  </List.Item>
                )}
              />
            </Card>
          )}
          <Feedback {...tasks} />
          <Card title="地块">
            <List
              dataSource={plots.data ?? []}
              renderItem={(p) => (
                <List.Item>
                  {p.name} · {p.location} · {p.manager}
                </List.Item>
              )}
            />
          </Card>
        </>
      )}
      {action && (
        <Entry
          action={action}
          close={() => {
            setAction(null);
            detail.reload();
          }}
          saved={(r) => {
            setNotice("已保存");
            setAction(null);
            plots.reload();
            batches.reload();
            detail.reload();
            tasks.reload();
            if (taskId) nav("/inventory/" + id, { replace: true });
            if (action.title === "登记批次") nav("/inventory/" + r.id);
          }}
        />
      )}
    </section>
  );
}
