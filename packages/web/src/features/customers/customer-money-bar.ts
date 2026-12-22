/**
 * Customers money bar figures (spec 4.0), always in home currency. Pure.
 *
 * M8-FX slice 4: a home customer's open and overdue balances are added as the engine sends them. A foreign
 * customer's balance is in its own currency with no rate, so its part comes from its delivered invoices instead,
 * each open balance converted at the invoice's stored rate (`homeCents`). Recently paid adds each payment at its
 * stored rate. A foreign customer's open credit memos (credit not yet applied or refunded) come off its open
 * balance at each memo's stored rate, as the engine's own balance does for a home customer. A foreign amount
 * without a rate is left out and counted in `unconverted` ("N not converted").
 * Multi-currency off: every customer is home, so the figures are the same sums as before.
 */
import type { CreditMemoSummary } from '@/data/sales-forms';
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
  credits: readonly CreditMemoSummary[] = [],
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
  for (const m of credits) {
    const code = currency.get(m.customerId);
    if (!isForeign(fx, code) || m.voided || m.remaining <= 0) continue;
    addHome(bar.open, -m.remaining, m.currency ?? code, m.exchangeRate, fx);
  }
  const since = addDays(today, -30);
  for (const p of payments) {
    if (p.paymentDate < since) continue;
    addHome(bar.paid, p.amount, p.currency ?? currency.get(p.customerId), p.exchangeRate, fx);
  }
  return bar;
}

/** Delivered, not fully paid. */
export const isOpenInvoice = (i: InvoiceSummary): boolean => Boolean(i.delivered) && i.balance > 0;

/** Credit not voided and not yet fully applied or refunded. */
export const isOpenCredit = (m: CreditMemoSummary): boolean => !m.voided && m.remaining > 0;

/** Open and due before `today`. */
export const isOverdueInvoice = (i: InvoiceSummary, today: string): boolean =>
  isOpenInvoice(i) && i.dueDate < today;

/**
 * Customers with `overdueBalance` worked out from every invoice (all pages): the open balance of each delivered
 * invoice due before `today`, in the customer's own currency (an invoice is in its customer's currency). The
 * shared customers query reads only the engine's first page of invoices for it. Without the list (still loading,
 * or sample data) the customers are returned as they are.
 */
export function withOverdueFromInvoices(
  customers: readonly Customer[],
  invoices: readonly InvoiceSummary[] | undefined,
  today: string,
): Customer[] {
  if (!invoices) return [...customers];
  const overdue = new Map<string, number>();
  for (const i of invoices) {
    if (!isOverdueInvoice(i, today)) continue;
    overdue.set(i.customerId, (overdue.get(i.customerId) ?? 0) + i.balance);
  }
  return customers.map((c) => ({ ...c, overdueBalance: overdue.get(c.id) ?? 0 }));
}
