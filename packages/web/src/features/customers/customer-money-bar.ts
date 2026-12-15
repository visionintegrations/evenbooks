/**
 * Customers money bar figures (spec 4.0), always in home currency. Pure.
 *
 * M8-FX slice 4: a home customer's open and overdue balances are added as the engine sends them. A foreign
 * customer's balance is in its own currency with no rate, so its part comes from its delivered invoices instead,
 * each open balance converted at the invoice's stored rate (`homeCents`). Recently paid adds each payment at its
 * stored rate. A foreign amount without a rate is left out and counted in `unconverted` ("N not converted").
 * Multi-currency off: every customer is home, so the figures are the same sums as before.
 */
import type { Customer, FxSettings, InvoiceSummary, PaymentSummary } from '@/data/types';
import { isForeign } from '@/features/currencies/doc-fx';
import { addHome, currencyByContact, emptyHomeTotal, type HomeTotal } from '@/features/transactions/txn-fx';
import { addDays } from '@/lib/dates';

export interface CustomerMoneyBar {
  overdue: HomeTotal;
  open: HomeTotal;
  paid: HomeTotal;
}

/** True when some customer's currency is not home (the bar then needs the invoice list). */
export const hasForeignCustomer = (customers: readonly Customer[], fx: FxSettings | null | undefined) =>
  customers.some((c) => isForeign(fx, c.currency));

export function customerMoneyBar(
  customers: readonly Customer[],
  invoices: readonly InvoiceSummary[],
  payments: readonly PaymentSummary[],
  fx: FxSettings | null | undefined,
  today: string,
): CustomerMoneyBar {
  const bar: CustomerMoneyBar = { overdue: emptyHomeTotal(), open: emptyHomeTotal(), paid: emptyHomeTotal() };
  const currency = currencyByContact(customers);
  for (const c of customers) {
    if (isForeign(fx, c.currency)) continue;
    if (c.overdueBalance > 0) bar.overdue.amount += c.overdueBalance;
    if (c.openBalance > 0) bar.open.amount += c.openBalance;
  }
  for (const i of invoices) {
    const code = currency.get(i.customerId);
    if (!isForeign(fx, code) || !i.delivered || i.balance <= 0) continue;
    const cur = i.currency ?? code;
    addHome(bar.open, i.balance, cur, i.exchangeRate, fx);
    if (i.dueDate < today) addHome(bar.overdue, i.balance, cur, i.exchangeRate, fx);
  }
  const since = addDays(today, -30);
  for (const p of payments) {
    if (p.paymentDate < since) continue;
    addHome(bar.paid, p.amount, p.currency ?? currency.get(p.customerId), p.exchangeRate, fx);
  }
  return bar;
}
