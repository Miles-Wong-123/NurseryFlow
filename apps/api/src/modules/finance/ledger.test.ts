import assert from "node:assert/strict";
import test from "node:test";
import { checkAllocation, settlementProfit } from "./ledger.ts";

test("allocates payment across nodes and leaves unallocated balance", () => {
  assert.equal(
    checkAllocation(700000, [
      { amount: 500000, balance: 500000 },
      { amount: 150000, balance: 220000 },
    ]),
    50000,
  );
});
test("rejects exceeding either payment or node capacity without writing", () => {
  assert.throws(() => checkAllocation(110, [{ amount: 101, balance: 100 }]));
  assert.throws(() =>
    checkAllocation(100, [
      { amount: 99, balance: 100 },
      { amount: 2, balance: 100 },
    ]),
  );
  assert.throws(() => checkAllocation(100, [{ amount: -1, balance: 100 }]));
});
test("settlement uses net confirmed revenue and collected direct costs", () => {
  assert.equal(settlementProfit(1000000, 600000, 130000), 270000);
});
