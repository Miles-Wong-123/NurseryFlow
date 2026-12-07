import type { PoolClient } from "pg";
import { audit } from "../../common/access";
import { completeRemeasurement } from "./remeasurement-tasks";
import {
  Actor,
  Payload,
  civil,
  date,
  fail,
  integer,
  logStock,
  optionalMeasure,
  proof,
  str,
} from "./stock";

function range(
  lower: unknown,
  upper: unknown,
  label: string,
  allowMinimum = false,
) {
  const min = optionalMeasure(lower, label + "下限");
  const max = optionalMeasure(upper, label + "上限");
  if (
    (min === null && max !== null) ||
    (min !== null && max === null && !allowMinimum)
  )
    fail(label + "须同时登记下限和上限");
  if (min !== null && max !== null && max < min)
    fail(label + "上限不能低于下限");
  return { min, max };
}

function measurementProfile(b: Payload) {
  const legacy =
    b.diameter !== undefined ||
    b.diameterBasis !== undefined ||
    b.unit !== undefined;
  const dbh = range(b.dbhMinCm, b.dbhMaxCm, "胸径");
  const ground = range(b.groundMinCm, b.groundMaxCm, "地径");
  const crown = range(b.crownMinM, b.crownMaxM, "冠幅", legacy);
  const height = range(b.heightMinM, b.heightMaxM, "株高", legacy);
  const ranges = { dbh, ground, crown, height };
  if (legacy) {
    if (dbh.min !== null || ground.min !== null || height.max !== null)
      fail("登记多项实测范围时请使用各项的下限和上限");
    if (
      !["dbh", "ground", "height", "crown"].includes(b.diameterBasis) ||
      !["cm", "m"].includes(b.unit)
    )
      fail("请核对规格值、测量口径及单位");
    const primary = range(b.diameter, b.diameterMax, "实测规格", true);
    if (primary.min === null) fail("请填写实测规格");
    return { ...ranges, basis: b.diameterBasis, unit: b.unit, primary };
  }
  for (const basis of ["dbh", "ground", "crown", "height"] as const) {
    const primary = ranges[basis];
    if (primary.min !== null)
      return {
        ...ranges,
        basis,
        unit: basis === "dbh" || basis === "ground" ? "cm" : "m",
        primary,
      };
  }
  fail("请至少登记一项完整的实测范围");
}

export async function recordMeasurement(
  c: PoolClient,
  user: Actor,
  before: Payload,
  b: Payload,
) {
  const measuredOn = date(b.measuredOn, "测量日期");
  const today = (
    await c.query(
      "SELECT timezone('Asia/Shanghai',clock_timestamp())::date::text AS today",
    )
  ).rows[0].today;
  if (
    measuredOn > today ||
    (before.measured_on && measuredOn < civil(before.measured_on))
  )
    fail("测量日期应介于上次测量与今天之间");
  const observed = integer(b.observedQuantity, "测量数量", 1, before.on_hand);
  const qualified = integer(b.qualified, "合格数量", 0, observed);
  const { dbh, ground, crown, height, basis, unit, primary } =
    measurementProfile(b);
  const rootBall = optionalMeasure(b.plannedRootBallCm, "计划土球直径");
  const photo = b.photoId
    ? await proof(c, b.photoId, "batch-photo", before.id)
    : null;
  const taken = photo ? date(b.photoTakenOn, "拍摄日期") : null;
  if (taken && taken > measuredOn) fail("拍摄日期不能晚于测量日期");
  const result = (
    await c.query(
      `INSERT INTO measurements(batch_id,measured_on,observed_quantity,qualified,diameter,diameter_basis,unit,tree_shape,
      photo_id,photo_taken_on,operator_id,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,
      dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,height_max_m)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
      [
        before.id,
        measuredOn,
        observed,
        qualified,
        primary.min,
        basis,
        unit,
        str(b.treeShape, "树形"),
        photo,
        taken,
        user.id,
        primary.max,
        crown.min,
        crown.max,
        height.min,
        rootBall,
        dbh.min,
        dbh.max,
        ground.min,
        ground.max,
        height.max,
      ],
    )
  ).rows[0];
  await c.query(
    "UPDATE batches SET qualified=$2,version=version+1 WHERE id=$1",
    [before.id, qualified],
  );
  await logStock(
    c,
    user,
    before.id,
    "measurement",
    0,
    qualified - before.qualified,
    "现场复测",
    result.id,
  );
  if (b.taskId)
    await completeRemeasurement(c, user, b.taskId, before, b, result.id);
  await audit(c, user, "batch.measure", "batch", before.id, {
    measurement: result.id,
    before: before.qualified,
    after: qualified,
  });
  return result;
}
