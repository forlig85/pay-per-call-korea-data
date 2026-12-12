/**
 * Korean withholding tax for the paid API (사업소득 3.3% / 기타소득 8.8% /
 * 이자·배당 15.4% / 일용근로 2.7%, VAT 10%, 10원 미만 절사).
 * Reference calculator, not tax advice.
 */

export type IncomeType = "business" | "other" | "interest_dividend" | "daily_worker";

export interface WithholdingQuery {
  amount: number;
  incomeType: IncomeType;
  amountIncludesVat?: boolean;
  vatRate?: number;
  expenseRate?: number;
}

const RATE: Record<IncomeType, number> = {
  business: 0.03,
  other: 0.2,
  interest_dividend: 0.14,
  daily_worker: 0.06 * 0.45,
};

function floor10(n: number): number {
  return Math.floor(n / 10) * 10;
}

export function calcWithholding(q: WithholdingQuery) {
  const amount = Number(q.amount);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("amount must be a non-negative number in KRW");
  if (!(q.incomeType in RATE)) throw new Error("incomeType must be business, other, interest_dividend or daily_worker");

  const vatRate = q.vatRate ?? 0.1;
  const includeVat = q.amountIncludesVat ?? false;
  const supplyValue = includeVat ? Math.round(amount / (1 + vatRate)) : Math.round(amount);
  const vat = includeVat ? Math.round(amount) - supplyValue : 0;

  const expenseRate = q.incomeType === "other" ? (q.expenseRate ?? 0.6) : null;
  let taxBase = supplyValue;
  if (q.incomeType === "other" && expenseRate !== null) taxBase = Math.round(supplyValue * (1 - expenseRate));
  if (q.incomeType === "daily_worker") taxBase = Math.max(0, supplyValue - 150_000);

  const incomeTax = floor10(taxBase * RATE[q.incomeType]);
  const localIncomeTax = floor10(incomeTax * 0.1);
  const totalWithheld = incomeTax + localIncomeTax;

  return {
    input: { amount, currency: "KRW", income_type: q.incomeType, amount_includes_vat: includeVat },
    supply_value: supplyValue,
    vat,
    tax_base: taxBase,
    income_tax: incomeTax,
    local_income_tax: localIncomeTax,
    total_withheld: totalWithheld,
    net_payment: Math.round(amount) - totalWithheld,
    effective_rate: amount > 0 ? Number(((totalWithheld / amount) * 100).toFixed(4)) : 0,
    rules: {
      income_tax_rate: RATE[q.incomeType],
      local_income_tax_rate: 0.1,
      expense_rate: expenseRate,
      daily_worker_deduction: q.incomeType === "daily_worker" ? 150_000 : null,
      vat_rate: includeVat ? vatRate : 0,
      rounding: "withheld tax floored below 10 KRW (10원 미만 절사)",
    },
  };
}

export function reverseWithholding(q: Omit<WithholdingQuery, "amount"> & { netAmount: number }) {
  const target = Number(q.netAmount);
  if (!Number.isFinite(target) || target < 0) throw new Error("netAmount must be a non-negative number in KRW");

  const net = (gross: number) => calcWithholding({ ...q, amount: gross }).net_payment;

  const rate =
    q.incomeType === "business"
      ? 0.033
      : q.incomeType === "interest_dividend"
        ? 0.154
        : q.incomeType === "other"
          ? 0.2 * 1.1 * (1 - (q.expenseRate ?? 0.6))
          : 0;
  const estimate =
    q.incomeType === "daily_worker"
      ? Math.round((target - 4_455) / 0.9703)
      : Math.round(target / (1 - rate)) * (q.amountIncludesVat ? 1 + (q.vatRate ?? 0.1) : 1);

  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  const scan = (center: number, radius: number) => {
    for (let offset = 0; offset <= radius; offset += 1) {
      for (const g of offset === 0 ? [center] : [center + offset, center - offset]) {
        if (g < 0 || net(g) !== target) continue;
        const distance = Math.abs(g - center);
        if (distance < bestDistance || (distance === bestDistance && g % 10 === 0)) {
          best = g;
          bestDistance = distance;
        }
      }
      if (best !== null && bestDistance === 0) return;
    }
  };
  scan(Math.round(estimate), 3_000);
  if (best === null) scan(Math.round(estimate), 200_000);

  const gross = best ?? Math.round(estimate);
  const result = calcWithholding({ ...q, amount: gross });
  return {
    ...result,
    requested_net: target,
    matched_net: result.net_payment,
    exact_match: result.net_payment === target,
    method: "analytic estimate refined by a local scan; tax is floored to 10 KRW so a short range of gross amounts gives the same net",
  };
}
