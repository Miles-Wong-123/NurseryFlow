import { BadRequestException } from "@nestjs/common";
import { parse } from "csv-parse/sync";

export type Payload = Record<string, any>;
export const basis: Record<string, string> = {
  dbh: "胸径",
  ground: "地径",
  height: "树高",
  crown: "冠幅",
};
export const dataFields = [
  "species",
  "measurement",
  "min_size",
  "max_size",
  "unit",
  "tree_shape",
  "quantity",
  "quantity_unit",
  "delivery_date",
  "min_crown_m",
  "min_height_m",
  "min_root_ball_cm",
] as const;
const legacyColumns = [
  "树种",
  "口径",
  "最小规格",
  "最大规格",
  "规格单位",
  "树形",
  "数量",
  "数量单位",
  "交期",
];
const columns = [
  ...legacyColumns,
  "最低冠幅(m)",
  "最低株高(m)",
  "最小土球直径(cm)",
];
export const csvTemplate =
  columns.join(",") + "\n朴树,胸径,12,14,cm,,20,株,2027-06-30,2.5,4.5,80\n";

export function field(value: unknown, label: string, required = true) {
  if (value == null && !required) return "";
  if (
    typeof value !== "string" ||
    value.length > 4000 ||
    (required && !value.trim())
  )
    throw new BadRequestException("请填写" + label);
  return value.trim();
}
export function id(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)
  )
    throw new BadRequestException("记录编号无效");
  return value;
}
export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === value;
}
export function day(value: unknown) {
  if (!validDate(value))
    throw new BadRequestException("日期无效，请填写年、月、日");
  return value;
}
function size(value: unknown, integer = false) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim()))
    return null;
  const n = Number(value);
  return Number.isFinite(n) &&
    n > 0 &&
    n <= 2147483647 &&
    (!integer || Number.isInteger(n))
    ? n
    : null;
}
function optionalMinimum(value: unknown, label: string) {
  if (value == null || (typeof value === "string" && !value.trim()))
    return null;
  const result = size(value);
  if (result === null) throw new BadRequestException(label + "须为正数");
  return result;
}
export function inquiryRow(input: Payload, raw: string, line: number | null) {
  const get = (key: string) => field(input[key], key, false);
  const measurementText = get("measurement");
  const measurement =
    Object.keys(basis).find(
      (k) => k === measurementText || basis[k] === measurementText,
    ) ?? null;
  const min_size = size(input.min_size),
    max_size = size(input.max_size);
  const row = {
    raw_text: raw,
    source_row: line,
    species: get("species"),
    measurement,
    min_size,
    max_size,
    unit: ["cm", "m"].includes(get("unit")) ? get("unit") : null,
    tree_shape: get("tree_shape"),
    min_crown_m: optionalMinimum(input.min_crown_m, "最低冠幅"),
    min_height_m: optionalMinimum(input.min_height_m, "最低株高"),
    min_root_ball_cm: optionalMinimum(input.min_root_ball_cm, "最小土球直径"),
    quantity: size(input.quantity, true),
    quantity_unit: get("quantity_unit") === "株" ? "株" : null,
    delivery_date: validDate(input.delivery_date) ? input.delivery_date : null,
  };
  const invalid: string[] = [];
  if (!row.species) invalid.push("树种");
  if (!measurement) invalid.push("测量口径");
  if (!min_size || !max_size || min_size > max_size) invalid.push("规格范围");
  if (!row.unit) invalid.push("规格单位");
  if (!row.quantity) invalid.push("数量");
  if (!row.quantity_unit) invalid.push("数量单位");
  if (!row.delivery_date) invalid.push("交期");
  return { ...row, invalid };
}
export function previewCsv(text: unknown) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 1048576)
    throw new BadRequestException("CSV 必须小于 1 MB");
  let records: { record: string[]; raw: string; info: { lines: number } }[];
  try {
    records = parse(text, {
      bom: true,
      raw: true,
      info: true,
      skip_empty_lines: true,
      relax_column_count: true,
    }) as unknown as typeof records;
  } catch {
    throw new BadRequestException("CSV 引号或换行格式不正确");
  }
  const header = records.shift()?.record ?? [];
  if (![columns.join(","), legacyColumns.join(",")].includes(header.join(",")))
    throw new BadRequestException("请使用模板表头");
  if (!records.length || records.length > 1000)
    throw new BadRequestException("每次导入 1 至 1000 行");
  return records.map(({ record, raw, info }) => {
    if (record.length > header.length)
      throw new BadRequestException("第 " + info.lines + " 行列数过多");
    return inquiryRow(
      Object.fromEntries(dataFields.map((key, index) => [key, record[index]])),
      raw,
      info.lines,
    );
  });
}
