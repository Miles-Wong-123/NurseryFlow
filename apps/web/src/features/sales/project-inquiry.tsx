import { useState } from "react";
import { Button, Modal } from "antd";

import { DocLink } from "../../shared/record-forms";
import {
  demandSpecification,
  measuredSpecification,
} from "../../shared/tree-specifications";
import { api, User } from "../../app/api";
import { Editor, Field, Grid, post, Row, Section, textColumn } from "./forms";
import { basisNames, labels, taskNames } from "./quote-form";

type ProjectProps = {
  p: Row;
  user: User;
  setEditor: (e: Editor) => void;
  action: (fn: () => Promise<unknown>, refresh?: boolean) => Promise<void>;
};
const inquiryFields: Field[] = [
  { name: "species", label: "树种" },
  {
    name: "measurement",
    label: "测量口径",
    type: "select",
    options: labels(basisNames),
  },
  { name: "min_size", label: "最小规格", type: "number", precision: 2 },
  { name: "max_size", label: "最大规格", type: "number", precision: 2 },
  {
    name: "unit",
    label: "规格单位",
    type: "select",
    options: labels({ cm: "厘米（cm）", m: "米（m）" }),
  },
  {
    name: "min_crown_m",
    label: "最低冠幅（m）",
    type: "number",
    precision: 2,
    min: 0.01,
    optional: true,
  },
  {
    name: "min_height_m",
    label: "最低株高（m）",
    type: "number",
    precision: 2,
    min: 0.01,
    optional: true,
  },
  {
    name: "min_root_ball_cm",
    label: "最小土球直径（cm）",
    type: "number",
    precision: 2,
    min: 0.01,
    optional: true,
  },
  { name: "tree_shape", label: "树形", optional: true },
  { name: "quantity", label: "数量", type: "number", min: 1 },
  {
    name: "quantity_unit",
    label: "数量单位",
    type: "select",
    options: labels({ 株: "株" }),
  },
  { name: "delivery_date", label: "交期", type: "date" },
];
const measuredColumn = {
  title: "批次实测",
  render: (_: unknown, r: Row) => (
    <>
      {measuredSpecification(r) || "待复测"}{" "}
      {r.photo_id && <DocLink id={r.photo_id} name="现场照片" />}
    </>
  ),
};
export function ProjectInquiry({
  p,
  user,
  files,
  setEditor,
  action,
  openCsv,
}: ProjectProps & { files: Row[]; openCsv: () => void }) {
  const key = p.id;
  const canWrite = ["sales", "admin"].includes(user.role);
  const [match, setMatch] = useState<Row>();
  function addTask(line: Row) {
    setMatch(undefined);
    setEditor({
      title: "登记配苗待办",
      fields: [
        {
          name: "kind",
          label: "待办类型",
          type: "select",
          options: labels(taskNames),
        },
        { name: "note", label: "处理说明", type: "area" },
      ],
      submit: (v) => post("/sales/inquiries/" + line.id + "/tasks", v),
    });
  }
  const taskList = p && (
    <Grid
      rows={p.tasks}
      columns={[
        { title: "事项", render: (_: unknown, r: Row) => taskNames[r.kind] },
        textColumn("说明", "note"),
        {
          title: "状态",
          render: (_: unknown, r: Row) =>
            r.status === "done" ? "已完成" : "待处理",
        },
        {
          title: "操作",
          render: (_: unknown, r: Row) =>
            canWrite &&
            r.status === "open" && (
              <Button
                onClick={() =>
                  action(() => post("/sales/tasks/" + r.id + "/complete"))
                }
              >
                完成
              </Button>
            ),
        },
      ]}
    />
  );
  return (
    <>
      <Section
        title="询价明细"
        actions={
          canWrite && (
            <>
              <Button onClick={openCsv}>CSV 预览导入</Button>
              <Button
                type="primary"
                onClick={() =>
                  setEditor({
                    title: "逐行录入询价",
                    initial: { unit: "cm", quantity_unit: "株" },
                    fields: [
                      { name: "raw_text", label: "客户原文", type: "area" },
                      ...inquiryFields.map((f) => ({ ...f, optional: true })),
                    ],
                    submit: (v) =>
                      post("/sales/projects/" + key + "/inquiries", v),
                  })
                }
              >
                录入询价
              </Button>
            </>
          )
        }
      >
        <Grid
          rows={p.lines}
          columns={[
            textColumn("原文", "raw_text"),
            {
              title: "规格",
              render: (_: unknown, r: Row) =>
                [r.species, demandSpecification(r)].filter(Boolean).join(" · "),
            },
            {
              title: "需求",
              render: (_: unknown, r: Row) =>
                r.quantity ? r.quantity + " 株" : "待补全",
            },
            textColumn("交期", "delivery_date"),
            {
              title: "已锁定及履约 / 有效预留 / 另可供 / 缺口",
              render: (_: unknown, r: Row) =>
                r.confirmed
                  ? [
                      r.allocated_quantity,
                      r.reserved_quantity,
                      r.available,
                      r.gap,
                    ].join(" / ") + " 株"
                  : "待确认",
            },
            {
              title: "操作",
              render: (_: unknown, r: Row) =>
                r.confirmed ? (
                  <Button
                    onClick={() =>
                      action(
                        async () =>
                          setMatch({
                            ...(await api<Row>(
                              "/sales/inquiries/" + r.id + "/matches",
                            )),
                            line: r,
                          }),
                        false,
                      )
                    }
                  >
                    查看配苗
                  </Button>
                ) : (
                  canWrite && (
                    <Button
                      onClick={() =>
                        setEditor({
                          title: "补全并确认询价行",
                          fields: inquiryFields,
                          initial: r,
                          submit: (v) =>
                            post("/sales/inquiries/" + r.id, v, "PATCH"),
                        })
                      }
                    >
                      补全确认
                    </Button>
                  )
                ),
            },
          ]}
        />
        {files.length > 0 && (
          <p>
            询价原件　
            {files.map((f) => (
              <a key={f.id} href={f.downloadUrl}>
                {f.filename}　
              </a>
            ))}
          </p>
        )}
      </Section>
      <Section title="配苗待办">{taskList}</Section>
      {match && (
        <Modal
          open
          title={
            match.line.species +
            " · 另可供 " +
            match.available +
            " 株 · 缺口 " +
            match.gap +
            " 株"
          }
          onCancel={() => setMatch(undefined)}
          footer={null}
          width={800}
        >
          <p>
            订单已落实 {match.allocated_quantity} 株 · 有效预留{" "}
            {match.reserved_quantity} 株 · 仍需落实 {match.remaining_quantity}{" "}
            株
          </p>
          {match.line.min_root_ball_cm != null && (
            <p>
              初步匹配依据计划土球直径。出圃时须逐行复核实测土球至少{" "}
              {match.line.min_root_ball_cm} cm。
            </p>
          )}
          <Section title="可合供批次">
            <Grid
              rows={match.candidates}
              columns={[
                textColumn("批次", "code"),
                measuredColumn,
                textColumn("可承诺（株）", "available"),
                {
                  title: "批次成本依据",
                  render: (_: unknown, r: Row) =>
                    r.cost_confirmed ? "已确认" : "待确认",
                },
                {
                  title: "来源",
                  render: (_: unknown, r: Row) =>
                    r.substitute ? "客户确认替代" : "符合规格",
                },
              ]}
            />
          </Section>
          <Section
            title="同树种其他批次"
            actions={
              canWrite && (
                <Button onClick={() => addTask(match.line)}>登记待办</Button>
              )
            }
          >
            <Grid
              rows={match.alternatives}
              columns={[
                textColumn("批次", "code"),
                measuredColumn,
                {
                  title: "排除原因",
                  render: (_: unknown, r: Row) =>
                    r.exclusion_reasons.join("；"),
                },
                textColumn("可承诺（株）", "available"),
                {
                  title: "批次成本依据",
                  render: (_: unknown, r: Row) =>
                    r.cost_confirmed ? "已确认" : "待确认",
                },
                {
                  title: "操作",
                  render: (_: unknown, r: Row) =>
                    canWrite &&
                    r.can_substitute && (
                      <Button
                        onClick={() => {
                          const line = match.line;
                          setMatch(undefined);
                          setEditor({
                            title: "确认替代规格 · " + r.code,
                            fields: [
                              {
                                name: "customer_confirmation",
                                label: "客户确认人及依据",
                                type: "area",
                              },
                            ],
                            submit: (v) =>
                              post(
                                "/sales/inquiries/" +
                                  line.id +
                                  "/substitutions",
                                {
                                  ...v,
                                  batch_id: r.id,
                                  expected_spec: r.current_spec,
                                },
                              ),
                          });
                        }}
                      >
                        登记替代确认
                      </Button>
                    ),
                },
              ]}
            />
          </Section>
        </Modal>
      )}
    </>
  );
}
