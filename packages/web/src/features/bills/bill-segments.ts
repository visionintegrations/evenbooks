import type { BillSummary, FxSettings } from '@/data/types';
import type { MoneyBarSegment } from '@/features/customers/MoneyBar';
import { addHome, emptyHomeTotal } from '@/features/transactions/txn-fx';

export type BillSegment = 'overdue' | 'open' | 'paid';

/** Which money-bar segment a bill falls in on `today` (yyyy-mm-dd). */
export const inBillSegment: Record<BillSegment, (b: BillSummary, today: string) => boolean> = {
  overdue: (b, today) => b.balance > 0 && b.dueDate < today,
  open: (b, today) => b.balance > 0 && b.dueDate >= today,
  paid: (b) => b.total > 0 && b.balance <= 0,
};

/**
 * The Bills money bar: Unpaid (Overdue, Due later) by open balance, Paid by total, in home currency. A foreign bill
 * counts at its stored rate (`addHome`); one with no rate is left out and counted in `unconverted`.
 */
export function billSegments(
  all: readonly BillSummary[],
  today: string,
  fx?: FxSettings | null,
): MoneyBarSegment<BillSegment>[] {
  const seg = (id: BillSegment, group: string, label: string, tone: MoneyBarSegment<BillSegment>['tone']) => {
    const rows = all.filter((b) => inBillSegment[id](b, today));
    const home = emptyHomeTotal();
    for (const b of rows) addHome(home, id === 'paid' ? b.total : b.balance, b.currency, b.exchangeRate, fx);
    return { id, group, label, tone, amount: home.amount, count: rows.length, unconverted: home.unconverted };
  };
  return [
    seg('overdue', 'Unpaid', 'Overdue', 'danger'),
    seg('open', 'Unpaid', 'Due later', 'warning'),
    seg('paid', 'Paid', 'Paid', 'positive'),
  ];
}
