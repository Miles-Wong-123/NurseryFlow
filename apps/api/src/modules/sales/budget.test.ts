import assert from "node:assert/strict";
import test from "node:test";
import { budgetInputs, compareBudget, quoteCapExceptions } from "./budget";

const stock = [
  {
    code: "A12",
    batch_id: "a",
    available: 34,
    held: 0,
    unit_cost_cents: 38000,
    cost_confirmed: true,
  },
  {
    code: "B07",
    batch_id: "b",
    available: 11,
    held: 0,
    unit_cost_cents: 38000,
    cost_confirmed: true,
  },
];
const enterprise = {
  sale_unit_cents: 68000,
  dig_load_unit_cents: 4500,
  own_freight_revenue_cents: 250000,
  own_freight_cost_cents: 250000,
  full_freight_revenue_cents: 390000,
  full_freight_cost_cents: 390000,
  outside_quantity: 35,
  outside_unit_cents: 80000,
};
const supply = {
  quantity: 80,
  allocated_quantity: 0,
  reserved_quantity: 0,
  available: 45,
  gap: 35,
};
test("prices only the matched batches and charges delivery separately", () => {
  const result = compareBudget(supply, stock, budgetInputs(enterprise));
  assert.deepEqual(
    result.allocations.map((a) => [a.code, a.quantity]),
    [
      ["A12", 34],
      ["B07", 11],
    ],
  );
  assert.equal(result.own.revenue_cents, 3310000);
  assert.equal(result.own.profit_cents, 1147500);
  assert.equal(result.full?.revenue_cents, 5830000);
  assert.equal(result.full?.profit_cents, 727500);
  assert.equal(result.profit_difference_cents, -420000);
  assert.equal(result.full_conditional, true);
});
test("missing direct cost blocks margin without blocking a priced offer", () => {
  const r = compareBudget(
    supply,
    stock.map((s) => ({ ...s, cost_confirmed: false })),
    budgetInputs(enterprise),
  );
  assert.equal(r.own.profit_cents, null);
  assert.equal(r.full?.profit_cents, null);
  assert.equal(r.full?.revenue_cents, 5830000);
});
test("unknown freight, insufficient offer, and zero stock produce no fictitious total", () => {
  const input = budgetInputs({
    sale_unit_cents: 50000,
    outside_quantity: 10,
    own_freight_revenue_cents: 120000,
  });
  const r = compareBudget({ ...supply, available: 0, gap: 80 }, [], input);
  assert.equal(r.own.revenue_cents, null);
  assert.equal(r.full, null);
  assert.equal(r.uncovered_quantity, 70);
  assert.equal(
    compareBudget(supply, stock, budgetInputs({ sale_unit_cents: 50000 })).own
      .revenue_cents,
    null,
  );
});
test("only the scope-independent price-cap conclusion is returned", () => {
  const input = { sale_unit_cents: 68000, delivered_cap_unit_cents: 47000 };
  const r = compareBudget(
    { ...supply, quantity: 75, available: 34, gap: 41 },
    stock.slice(0, 1),
    budgetInputs(input),
  );
  assert.equal(r.order_cap_cents, 3525000);
  assert.equal(r.cap_status, "exceeds_lower_bound");
  assert.equal(
    compareBudget(
      supply,
      stock,
      budgetInputs({ ...input, sale_unit_cents: 42000 }),
    ).cap_status,
    "needs_tax_and_freight",
  );
});
test("held stock is used before free stock and allocated quantity is excluded", () => {
  const r = compareBudget(
    {
      ...supply,
      quantity: 30,
      allocated_quantity: 5,
      reserved_quantity: 20,
      available: 5,
      gap: 0,
    },
    [stock[0], { ...stock[1], held: 20, available: 0 }],
    budgetInputs({ sale_unit_cents: 60000, own_freight_revenue_cents: 0 }),
  );
  assert.equal(r.own.quantity, 25);
  assert.equal(r.own.revenue_cents, 1500000);
  assert.deepEqual(
    r.allocations.map((a) => [a.code, a.quantity]),
    [
      ["A12", 5],
      ["B07", 20],
    ],
  );
});
test("confirmed zero costs differ from unknown costs and freight revenue can differ from cost", () => {
  const r = compareBudget(
    { ...supply, quantity: 24, available: 24, gap: 0 },
    [{ ...stock[0], unit_cost_cents: 0 }],
    budgetInputs({
      sale_unit_cents: 50000,
      dig_load_unit_cents: 0,
      own_freight_revenue_cents: 120000,
      own_freight_cost_cents: 110000,
    }),
  );
  assert.equal(r.own.plants_cents, 1200000);
  assert.equal(r.own.delivered_unit_cents, 55000);
  assert.equal(r.own.profit_cents, 1210000);
});
test("refuses non-integral cents, invalid confirmation, and unsafe totals", () => {
  assert.throws(() => budgetInputs({ sale_unit_cents: 10.3 }));
  assert.throws(() => budgetInputs({ outside_confirmed: "false" }));
  assert.throws(() =>
    compareBudget(
      supply,
      stock,
      budgetInputs({ sale_unit_cents: Number.MAX_SAFE_INTEGER }),
    ),
  );
});

test("formal delivered caps use gross quoted prices, quoted quantity and gross fees", () => {
  const capped = {
    inquiry_line_id: "lot",
    quantity: 34,
    delivered_cap_unit_cents: 47000,
    quoted_unit_cents: 46000,
  };
  assert.deepEqual(quoteCapExceptions([capped], 1, 34000), []);
  assert.deepEqual(quoteCapExceptions([capped], 1, 34001), ["delivered_cap"]);
  assert.deepEqual(
    quoteCapExceptions([{ ...capped, quoted_unit_cents: 47001 }], 2, 0),
    ["delivered_cap"],
  );
  assert.deepEqual(quoteCapExceptions([capped], 2, 35000), [
    "delivered_cap_scope",
  ]);
  assert.deepEqual(quoteCapExceptions([], 2, 35000), []);
});
