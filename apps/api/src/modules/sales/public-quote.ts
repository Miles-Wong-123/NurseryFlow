import type { PublicQuoteLineV1, PublicQuoteV1 } from "@nurseryflow/contracts";
import { db } from "../../common/db";
import { basis } from "./inquiry";

export async function publicQuoteLines(
  quoteId: string,
): Promise<PublicQuoteLineV1[]> {
  const { rows } = await db.query(
    `SELECT description,quantity,CASE WHEN kind='tree' THEN '株' ELSE '项' END AS quantity_unit,unit_price_cents,tax_bps,net_cents,total_cents,
    spec->>'species' AS species,spec->>'measurement' AS measurement,spec->>'min_size' AS minimum,
    spec->>'max_size' AS maximum,spec->>'unit' AS unit,spec->>'min_crown_m' AS min_crown_m,spec->>'min_height_m' AS min_height_m,spec->>'min_root_ball_cm' AS min_root_ball_cm,spec->>'tree_shape' AS tree_shape,spec->>'delivery_date' AS delivery_date
    FROM quote_lines WHERE quote_id=$1 ORDER BY position`,
    [quoteId],
  );
  return rows.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    quantity_unit: l.quantity_unit,
    unit_price_cents: l.unit_price_cents,
    tax_bps: l.tax_bps,
    net_cents: l.net_cents,
    total_cents: l.total_cents,
    specification: l.species
      ? [
          basis[l.measurement],
          l.minimum + "–" + l.maximum + " " + l.unit,
          l.min_crown_m && "冠幅 ≥ " + l.min_crown_m + " m",
          l.min_height_m && "株高 ≥ " + l.min_height_m + " m",
          l.min_root_ball_cm &&
            "土球直径 ≥ " + l.min_root_ball_cm + " cm（出圃实测）",
          l.tree_shape,
          l.delivery_date && "到场 " + l.delivery_date,
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
  }));
}

function esc(value: string | number): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return String(value).replace(/[&<>"']/g, (ch) => entities[ch]);
}
function yuan(value: string | bigint): string {
  const n = BigInt(value);
  return (n / 100n).toString() + "." + (n % 100n).toString().padStart(2, "0");
}

export function renderPublicQuote(q: PublicQuoteV1): string {
  const rows = q.lines.map((l) => {
    const cells = [
      l.description,
      l.specification,
      l.quantity + " " + l.quantity_unit,
      yuan(l.unit_price_cents),
      l.tax_bps / 100 + "%",
      yuan(l.net_cents),
      yuan(BigInt(l.total_cents) - BigInt(l.net_cents)),
      yuan(l.total_cents),
    ];
    return (
      "<tr>" + cells.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>"
    );
  });
  const headings = [
    "项目",
    "规格与交期",
    "数量",
    "含税单价（元）",
    "税率",
    "不含税金额",
    "税额",
    "含税金额",
  ];
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>报价单 ${esc(q.code)}</title>
    <style>body{font:15px/1.6 sans-serif;color:#172c22;margin:4vw}table{width:100%;border-collapse:collapse}th,td{padding:.65em;text-align:left;border-bottom:1px solid #aaa}h2{text-align:right}@media print{body{margin:0}}</style></head>
    <body><main><h1>苗木报价单</h1><p>${esc(q.code)} · V${esc(q.version)} · 有效期至 ${esc(q.valid_until)}</p>
    <p>客户 ${esc(q.customer_name)}　项目 ${esc(q.project_name)}</p><p>交付地点 ${esc(q.delivery_location)}</p>
    <table><thead><tr>${headings.map((h) => "<th>" + h + "</th>").join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>
    <h2>合计 ¥${yuan(q.total_cents)}</h2><p>不含税金额 ¥${yuan(q.net_cents)}　税额 ¥${yuan(BigInt(q.total_cents) - BigInt(q.net_cents))}</p>
    <p>服务范围 ${esc(q.service_scope)}</p><p>付款及交付条款 ${esc(q.terms)}　账期 ${esc(q.term_days)} 天</p></main></body></html>`;
}
