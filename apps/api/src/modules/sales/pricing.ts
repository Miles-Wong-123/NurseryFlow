export function natural(
  value: unknown,
  name: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new RangeError(name + "超出允许范围");
  }
  return value;
}

export function priceLine(
  quantity: number,
  price: number,
  tax: number,
  cost: number,
) {
  natural(quantity, "数量", 1, 2147483647);
  natural(price, "含税价");
  natural(cost, "直接成本");
  natural(tax, "税率", 0, 10000);
  const total = BigInt(quantity) * BigInt(price);
  const denominator = BigInt(10000 + tax);
  const net = (total * 10000n + denominator / 2n) / denominator;
  return {
    total_cents: natural(Number(total), "行金额"),
    net_cents: Number(net),
    tax_cents: Number(total - net),
    estimated_cost_cents: natural(quantity * cost, "预计成本"),
  };
}

export function pricingExceptions(
  net: number,
  cost: number,
  belowFloor: boolean,
  term: number,
  rule: { margin_bps: number; term_days: number },
) {
  const exceptions = [];
  if (belowFloor) exceptions.push("floor");
  if (
    !net ||
    BigInt(net - cost) * 10000n < BigInt(net) * BigInt(rule.margin_bps)
  )
    exceptions.push("margin");
  if (term > rule.term_days) exceptions.push("term");
  return exceptions;
}
