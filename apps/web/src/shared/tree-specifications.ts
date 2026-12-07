import { basis, type Row } from "./record-forms";

export const batchDimensions = [
  {
    basis: "dbh",
    label: "胸径",
    unit: "cm",
    min: "dbhMinCm",
    max: "dbhMaxCm",
    lower: "dbh_min_cm",
    upper: "dbh_max_cm",
  },
  {
    basis: "ground",
    label: "地径",
    unit: "cm",
    min: "groundMinCm",
    max: "groundMaxCm",
    lower: "ground_min_cm",
    upper: "ground_max_cm",
  },
  {
    basis: "crown",
    label: "冠幅",
    unit: "m",
    min: "crownMinM",
    max: "crownMaxM",
    lower: "crown_min_m",
    upper: "crown_max_m",
  },
  {
    basis: "height",
    label: "株高",
    unit: "m",
    min: "heightMinM",
    max: "heightMaxM",
    lower: "height_min_m",
    upper: "height_max_m",
  },
] as const;

function range(lower: string | number, upper?: string | number) {
  return upper != null && Number(upper) !== Number(lower)
    ? lower + "–" + upper
    : String(lower);
}

export function measuredRanges(batch: Row) {
  const values: Row = {};
  for (const d of batchDimensions) {
    if (
      batch[d.upper] == null &&
      batch.diameter_basis === d.basis &&
      batch.diameter != null
    ) {
      // Old measurements store a single primary dimension and its original unit.
      const factor = batch.unit === d.unit ? 1 : d.unit === "m" ? 0.01 : 100;
      values[d.min] = Number((Number(batch.diameter) * factor).toPrecision(15));
      values[d.max] = Number(
        (Number(batch.diameter_max ?? batch.diameter) * factor).toPrecision(15),
      );
    } else if (batch[d.lower] != null) {
      values[d.min] = Number(batch[d.lower]);
      if (batch[d.upper] != null) values[d.max] = Number(batch[d.upper]);
    }
  }
  return values;
}

export function measuredSpecification(batch: Row) {
  const values = measuredRanges(batch);
  return [
    ...batchDimensions
      .filter((d) => values[d.min] != null)
      .map(
        (d) =>
          d.label +
          " " +
          (values[d.max] == null ? "≥ " : "") +
          range(values[d.min], values[d.max]) +
          " " +
          d.unit,
      ),
    batch.planned_root_ball_cm != null &&
      "计划土球 " + batch.planned_root_ball_cm + " cm",
    batch.tree_shape,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function demandSpecification(line: Row) {
  return [
    line.min_size != null &&
      `${basis[line.measurement] ?? "规格"} ${range(line.min_size, line.max_size)} ${line.unit ?? ""}`,
    line.min_crown_m != null && `冠幅 ≥ ${line.min_crown_m} m`,
    line.min_height_m != null && `株高 ≥ ${line.min_height_m} m`,
    line.min_root_ball_cm != null && `土球 ≥ ${line.min_root_ball_cm} cm`,
    line.tree_shape,
  ]
    .filter(Boolean)
    .join(" · ");
}
