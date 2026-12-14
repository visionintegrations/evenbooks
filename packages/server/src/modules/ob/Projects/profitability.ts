/**
 * Evenbooks M7.2: project profitability from GL rows (income and costs in books) plus
 * labor cost from time (never posted). Exact BigInt thousandths throughout.
 */
import { Milli, ZERO, milliToNumber, normalAmount } from '../Reports/money';

export const INCOME_TYPES = ['income', 'other-income'];
export const COST_TYPES = ['cost-of-goods-sold', 'expense', 'other-expense'];

export interface ProjectGlRow {
  projectId: number | null;
  accountId: number;
  debit: Milli;
  credit: Milli;
}

export interface AccountTypeInfo {
  accountType: string;
  normal: string;
}

export interface ProfitTotals {
  income: Milli;
  costsInBooks: Milli;
  laborCost: Milli;
}

export const emptyTotals = (): ProfitTotals => ({
  income: ZERO,
  costsInBooks: ZERO,
  laborCost: ZERO,
});

/** Sums income and costs in books per project id (null = no project). */
export function sumProjectGl(
  rows: ProjectGlRow[],
  accounts: Map<number, AccountTypeInfo>,
): Map<number | null, ProfitTotals> {
  const out = new Map<number | null, ProfitTotals>();
  for (const row of rows) {
    const account = accounts.get(row.accountId);
    if (!account) continue;
    const isIncome = INCOME_TYPES.includes(account.accountType);
    const isCost = COST_TYPES.includes(account.accountType);
    if (!isIncome && !isCost) continue;
    const key = row.projectId ? Number(row.projectId) : null;
    const t = out.get(key) || emptyTotals();
    const amount = normalAmount(row.debit, row.credit, account.normal);
    if (isIncome) t.income += amount;
    else t.costsInBooks += amount;
    out.set(key, t);
  }
  return out;
}

/** Margin % with 2 decimals (half away from zero), null when there is no income. */
export function marginPercent(profit: Milli, income: Milli): number | null {
  if (income === ZERO) return null;
  const negative = profit < 0n !== income < 0n && profit !== ZERO;
  const p = profit < 0n ? -profit : profit;
  const i = income < 0n ? -income : income;
  // Percent with 2 decimals = profit / income × 10000 hundredths, rounded half away from zero.
  const hundredths = (p * 10000n * 2n + i) / (2n * i);
  return (negative ? -1 : 1) * (Number(hundredths) / 100);
}

export function serializeTotals(t: ProfitTotals) {
  const totalCosts = t.costsInBooks + t.laborCost;
  const profit = t.income - totalCosts;
  return {
    income: milliToNumber(t.income),
    costsInBooks: milliToNumber(t.costsInBooks),
    laborCost: milliToNumber(t.laborCost),
    totalCosts: milliToNumber(totalCosts),
    profit: milliToNumber(profit),
    marginPercent: marginPercent(profit, t.income),
  };
}
