import { useState } from "react";
import { Button, Modal, Select, Space } from "antd";

import { api, User } from "../../app/api";
import {
  Editor,
  Field,
  Grid,
  money,
  post,
  Row,
  Section,
  textColumn,
} from "./forms";
import {
  exceptionNames,
  kinds,
  labels,
  QuoteLines,
  quotePayload,
  quoteStates,
} from "./quote-form";

type ProjectProps = {
  p: Row;
  user: User;
  setEditor: (e: Editor) => void;
  action: (fn: () => Promise<unknown>, refresh?: boolean) => Promise<void>;
};
const quoteFields: Field[] = [
  { name: "valid_until", label: "报价有效期", type: "date" },
  { name: "terms", label: "付款及交付条款", type: "area" },
  { name: "service_scope", label: "服务范围" },
  { name: "term_days", label: "账期（天）", type: "number" },
];
export function ProjectQuotes({ p, user, setEditor, action }: ProjectProps) {
  const key = p.id;
  const canWrite = ["sales", "admin"].includes(user.role);
  const [quotation, setQuotation] = useState<Row>(),
    [filter, setFilter] = useState("all");
  function editQuote(old?: Row) {
    const lines: Row[] = p!.lines.filter((l: Row) => l.confirmed);
    const initial = old
      ? {
          ...old,
          lines: old.lines.map((l: Row) => ({
            ...l,
            tree_quantity: l.kind === "tree" ? l.quantity : undefined,
            price: l.unit_price_cents / 100,
            cost: l.estimated_cost_cents / l.quantity / 100,
            tax: l.tax_bps / 100,
          })),
        }
      : {
          term_days: 30,
          lines: [{ kind: "tree", inquiry_line_id: lines[0]?.id, tax: 0 }],
        };
    setQuotation(undefined);
    setEditor({
      title: "建立新报价版本",
      initial,
      fields: quoteFields,
      children: <QuoteLines inquiries={lines} />,
      submit: (v) =>
        post("/sales/projects/" + key + "/quotes", quotePayload(v)),
    });
  }
  return (
    <>
      <Section
        title="报价版本"
        actions={
          <>
            <Select
              aria-label="报价状态"
              value={filter}
              onChange={setFilter}
              options={labels({ all: "全部状态", ...quoteStates })}
            />
            {canWrite && (
              <Button
                type="primary"
                disabled={!p.lines.some((r: Row) => r.confirmed)}
                onClick={() => editQuote()}
              >
                新建报价
              </Button>
            )}
          </>
        }
      >
        <Grid
          rows={p.quotes.filter(
            (r: Row) => filter === "all" || filter === r.status,
          )}
          columns={[
            {
              title: "版本",
              render: (_: unknown, r: Row) => r.code + " · V" + r.version,
            },
            {
              title: "状态",
              render: (_: unknown, r: Row) => quoteStates[r.status],
            },
            textColumn("有效期", "valid_until"),
            {
              title: "含税总价",
              render: (_: unknown, r: Row) => money(r.total_cents),
            },
            {
              title: "预计毛利",
              render: (_: unknown, r: Row) =>
                money(r.net_cents - r.estimated_cost_cents),
            },
            {
              title: "操作",
              render: (_: unknown, r: Row) => (
                <Space wrap>
                  <Button
                    onClick={() =>
                      action(
                        async () =>
                          setQuotation(await api<Row>("/sales/quotes/" + r.id)),
                        false,
                      )
                    }
                  >
                    查看
                  </Button>
                  {canWrite && r.status === "draft" && (
                    <Button
                      onClick={() =>
                        action(() => post("/sales/quotes/" + r.id + "/submit"))
                      }
                    >
                      提交
                    </Button>
                  )}
                  {["admin", "boss"].includes(user.role) &&
                    r.status === "pending" &&
                    r.submitted_by !== user.id && (
                      <Button
                        onClick={() =>
                          setEditor({
                            title: "审批报价 V" + r.version,
                            fields: [
                              {
                                name: "result",
                                label: "审批结果",
                                type: "select",
                                options: labels({ yes: "通过", no: "退回" }),
                              },
                              { name: "note", label: "审批意见", type: "area" },
                            ],
                            submit: (v) =>
                              post("/sales/quotes/" + r.id + "/approval", {
                                approve: v.result === "yes",
                                note: v.note,
                              }),
                          })
                        }
                      >
                        审批
                      </Button>
                    )}
                  {canWrite && r.status === "approved" && (
                    <Button
                      onClick={() =>
                        action(() => post("/sales/quotes/" + r.id + "/publish"))
                      }
                    >
                      发布
                    </Button>
                  )}
                  {r.status === "published" && (
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={"/api/v1/sales/quotes/" + r.id + "/print"}
                    >
                      客户打印件
                    </a>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Section>
      {quotation && (
        <Modal
          open
          title={
            quotation.code +
            " · V" +
            quotation.version +
            " · " +
            quoteStates[quotation.status]
          }
          onCancel={() => setQuotation(undefined)}
          footer={
            canWrite ? (
              <Button onClick={() => editQuote(quotation)}>复制为新版本</Button>
            ) : null
          }
          width={840}
        >
          <p>
            有效期至 {quotation.valid_until}　账期 {quotation.term_days} 天　
            {quotation.terms}
          </p>
          <p>服务范围　{quotation.service_scope}</p>
          <Grid
            rows={quotation.lines}
            columns={[
              {
                title: "项目",
                render: (_: unknown, r: Row) =>
                  kinds[r.kind] + " · " + r.description,
              },
              textColumn("数量", "quantity"),
              {
                title: "含税单价",
                render: (_: unknown, r: Row) => money(r.unit_price_cents),
              },
              ...(quotation.rule_snapshot?.delivered_caps?.length
                ? [
                    {
                      title: "本版含税到场限价（元/株）",
                      render: (_: unknown, r: Row) => {
                        const cap = quotation.rule_snapshot.delivered_caps.find(
                          (c: Row) => c.inquiry_line_id === r.inquiry_line_id,
                        );
                        return cap ? money(cap.delivered_cap_unit_cents) : "—";
                      },
                    },
                  ]
                : []),
              {
                title: "税率",
                render: (_: unknown, r: Row) => r.tax_bps / 100 + "%",
              },
              {
                title: "预计成本",
                render: (_: unknown, r: Row) => money(r.estimated_cost_cents),
              },
              textColumn("成本依据", "cost_basis"),
            ]}
          />
          <p>
            不含税收入 {money(quotation.net_cents)}　预计毛利{" "}
            {money(quotation.net_cents - quotation.estimated_cost_cents)}
          </p>
          <p>
            含税行金额按数量与含税单价相乘，不含税金额按行除以（1 +
            税率），四舍五入到分后汇总。预计毛利使用本版本的不含税收入减预计直接成本。
          </p>
          <p>
            审批例外　
            {quotation.exceptions
              .map((v: string) => exceptionNames[v])
              .join("、") || "无"}
            　{quotation.approval_note}
          </p>
        </Modal>
      )}
    </>
  );
}
