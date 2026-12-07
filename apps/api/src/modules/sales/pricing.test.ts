import test from "node:test";
import assert from "node:assert/strict";
import { priceLine, pricingExceptions } from "./pricing.ts";

test("rounds tax exclusive revenue by line before adding totals", () => {
  assert.deepEqual(priceLine(3, 1130, 1300, 600), {
    total_cents: 3390,
    net_cents: 3000,
    tax_cents: 390,
    estimated_cost_cents: 1800,
  });
  assert.equal(priceLine(1, 6, 1300, 0).net_cents, 5);
  assert.equal(priceLine(1, 7, 1300, 0).net_cents, 6);
});
test("flags floor, margin and payment exceptions independently", () => {
  assert.deepEqual(
    pricingExceptions(10000, 9500, true, 61, {
      margin_bps: 1500,
      term_days: 60,
    }),
    ["floor", "margin", "term"],
  );
  assert.deepEqual(
    pricingExceptions(10000, 8500, false, 60, {
      margin_bps: 1500,
      term_days: 60,
    }),
    [],
  );
});
test("refuses negative, fractional or unsafe cent values", () => {
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER])
    assert.throws(() => priceLine(2, value, 0, 0));
});
