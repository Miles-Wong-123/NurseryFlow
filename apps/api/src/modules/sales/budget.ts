import { BadRequestException } from "@nestjs/common";
import { count } from "./sales-access";

const amounts = {
  sale_unit_cents: "除税苗木单价",
  dig_load_unit_cents: "自有苗每株挖装成本",
  outside_unit_cents: "外采到圃单价",
  own_freight_revenue_cents: "自供对客运费",
  own_freight_cost_cents: "自供运输成本",
  full_freight_revenue_cents: "配齐对客运费",
  full_freight_cost_cents: "配齐运输成本",
  delivered_cap_unit_cents: "含税到场单价上限",
};
type Money = number | null;
type Inputs = Record<keyof typeof amounts, Money> & {
  outside_quantity: number;
  outside_confirmed: boolean;
};
export function budgetInputs(raw: Record<string, unknown>): Inputs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new BadRequestException("请填写预算参数");
  const prices = Object.fromEntries(
    Object.entries(amounts).map(([key, label]) => [
      key,
      raw[key] == null ? null : count(raw[key], label),
    ]),
  ) as Record<keyof typeof amounts, Money>;
  if (
    raw.outside_confirmed != null &&
    typeof raw.outside_confirmed !== "boolean"
  )
    throw new BadRequestException("外采确认状态无效");
  return {
    ...prices,
    outside_quantity: count(
      raw.outside_quantity ?? 0,
      "外采报量",
      0,
      2147483647,
    ),
    outside_confirmed: raw.outside_confirmed === true,
  };
}
type BudgetBatch = {
  batch_id: string;
  code: string;
  available: number;
  held: number;
  cost_confirmed: boolean;
  unit_cost_cents: number;
};
type Supply = {
  quantity: number;
  allocated_quantity: number;
  reserved_quantity: number;
  available: number;
  gap: number;
};
function multiply(price: Money, quantity: number): Money {
  if (!quantity) return 0;
  return price == null ? null : count(price * quantity, "预算金额");
}
function sum(amounts: Money[]): Money {
  return amounts.reduce<Money>(
    (total, amount) =>
      total == null || amount == null
        ? null
        : count(total + amount, "预算合计"),
    0,
  );
}
export function compareBudget(
  supply: Supply,
  batches: BudgetBatch[],
  inputs: Inputs,
) {
  // Only still-eligible reservations belonging to this inquiry can supplement free stock.
  let held = supply.reserved_quantity,
    free = supply.available;
  const allocations = batches
    .map((batch) => {
      const reserved = Math.min(held, batch.held);
      const additional = Math.min(free, batch.available);
      held -= reserved;
      free -= additional;
      return { ...batch, quantity: reserved + additional };
    })
    .filter((a) => a.quantity > 0);
  const ownQuantity = allocations.reduce((n, a) => n + a.quantity, 0);
  const gap = supply.quantity - supply.allocated_quantity - ownQuantity;
  const stockCost = sum(
    allocations.map((a) =>
      multiply(a.cost_confirmed ? a.unit_cost_cents : null, a.quantity),
    ),
  );
  const digging = multiply(inputs.dig_load_unit_cents, ownQuantity);
  function plan(outside: number, freightRevenue: Money, freightCost: Money) {
    const quantity = ownQuantity + outside;
    const plants = multiply(inputs.sale_unit_cents, quantity);
    const revenue = quantity ? sum([plants, freightRevenue]) : null;
    const purchase = multiply(inputs.outside_unit_cents, outside);
    const cost = quantity
      ? sum([stockCost, digging, purchase, freightCost])
      : null;
    return {
      quantity,
      plants_cents: plants,
      freight_revenue_cents: quantity ? freightRevenue : null,
      revenue_cents: revenue,
      stocks_cost_cents: stockCost,
      digging_cents: digging,
      outside_cost_cents: purchase,
      freight_cost_cents: quantity ? freightCost : null,
      cost_cents: cost,
      profit_cents: revenue == null || cost == null ? null : revenue - cost,
      delivered_unit_cents:
        revenue == null
          ? null
          : Number(
              (BigInt(revenue) + BigInt(Math.floor(quantity / 2))) /
                BigInt(quantity),
            ),
    };
  }
  const own = plan(
    0,
    inputs.own_freight_revenue_cents,
    inputs.own_freight_cost_cents,
  );
  const full =
    gap > 0 && inputs.outside_quantity >= gap
      ? plan(
          gap,
          inputs.full_freight_revenue_cents,
          inputs.full_freight_cost_cents,
        )
      : null;
  const cap = inputs.delivered_cap_unit_cents;
  return {
    requested_quantity: supply.quantity,
    allocated_quantity: supply.allocated_quantity,
    reserved_quantity: supply.reserved_quantity,
    own_quantity: ownQuantity,
    gap,
    allocations: allocations.map(
      ({ batch_id, code, quantity, cost_confirmed }) => ({
        batch_id,
        code,
        quantity,
        cost_confirmed,
      }),
    ),
    uncovered_quantity: Math.max(0, gap - inputs.outside_quantity),
    own,
    full,
    full_conditional: !!full && !inputs.outside_confirmed,
    profit_difference_cents:
      full?.profit_cents == null || own.profit_cents == null
        ? null
        : count(
            full.profit_cents - own.profit_cents,
            "毛利变化",
            -Number.MAX_SAFE_INTEGER,
          ),
    order_cap_cents: multiply(cap, supply.quantity),
    cap_status:
      cap == null
        ? null
        : inputs.sale_unit_cents != null && inputs.sale_unit_cents > cap
          ? "exceeds_lower_bound"
          : "needs_tax_and_freight",
  };
}

export interface QuotedCap {
  inquiry_line_id: string;
  quantity: number;
  delivered_cap_unit_cents: number;
  quoted_unit_cents: number;
}

export function quoteCapExceptions(
  caps: QuotedCap[],
  treeLineCount: number,
  extraGrossCents: number,
) {
  const flags: string[] = [];
  if (
    caps.some((line) => {
      // A single tree line carries all extra charges. Fees on a multi-line quote have no recorded apportionment.
      const attributableFees = treeLineCount === 1 ? extraGrossCents : 0;
      return (
        BigInt(line.quoted_unit_cents) * BigInt(line.quantity) +
          BigInt(attributableFees) >
        BigInt(line.delivered_cap_unit_cents) * BigInt(line.quantity)
      );
    })
  )
    flags.push("delivered_cap");
  if (caps.length > 0 && treeLineCount > 1 && extraGrossCents > 0)
    flags.push("delivered_cap_scope");
  return flags;
}
