import { basis, type Row } from "./record-forms";

function range(lower: string | number, upper?: string | number) {
  return upper != null && Number(upper) !== Number(lower)
    ? lower + "–" + upper
    : String(lower);
}

export function measuredSpecification(batch: Row) {
  return [
    batch.diameter != null &&
      `${basis[batch.diameter_basis]} ${range(batch.diameter, batch.diameter_max)} ${batch.unit}`,
    batch.crown_min_m != null &&
      `冠幅 ${range(batch.crown_min_m, batch.crown_max_m)} m`,
    batch.height_min_m != null && `最低株高 ${batch.height_min_m} m`,
    batch.planned_root_ball_cm != null &&
      `计划土球 ${batch.planned_root_ball_cm} cm`,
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
