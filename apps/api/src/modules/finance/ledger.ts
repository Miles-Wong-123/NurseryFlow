export function checkAllocation(
  unallocated: number,
  lines: { amount: number; balance: number }[],
) {
  if (!lines.length) throw new RangeError("至少选择一个付款节点");
  let remaining = unallocated;
  for (const line of lines) {
    if (
      !Number.isSafeInteger(line.amount) ||
      line.amount <= 0 ||
      line.amount > line.balance
    ) {
      throw new RangeError("分配金额超出节点余额");
    }
    remaining -= line.amount;
    if (remaining < 0) throw new RangeError("分配金额超出到账未分配余额");
  }
  return remaining;
}

export function settlementProfit(
  netRevenue: number,
  stockCost: number,
  otherCost: number,
) {
  return netRevenue - stockCost - otherCost;
}
