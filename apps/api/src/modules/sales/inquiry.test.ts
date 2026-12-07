import assert from "node:assert/strict";
import test from "node:test";
import { csvTemplate, previewCsv } from "./inquiry";

test("CSV 保留复合要求，旧版九列询价不新增限制", () => {
  const [full] = previewCsv(csvTemplate);
  assert.deepEqual(
    [full.min_crown_m, full.min_height_m, full.min_root_ball_cm],
    [2.5, 4.5, 80],
  );
  assert.deepEqual(full.invalid, []);
  const legacy = csvTemplate
    .trim()
    .split("\n")
    .map((row) => row.split(",").slice(0, 9).join(","))
    .join("\n");
  const [old] = previewCsv(legacy);
  assert.deepEqual(
    [old.min_crown_m, old.min_height_m, old.min_root_ball_cm],
    [null, null, null],
  );
  assert.deepEqual(old.invalid, []);
  assert.throws(
    () => previewCsv(csvTemplate.replace("2.5,4.5,80", "2.5,-4.5,80")),
    /株高须为正数/,
  );
});
