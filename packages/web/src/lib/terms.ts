/**
 * Payment terms (A4). The engine owns the list (`/api/ob/payment-terms`); when a company's engine does not have
 * A4 yet the built-in QuickBooks starter list is used and nothing is sent to the server.
 *
 * `dueDateForTerm` mirrors the engine's `computeTermDueDate` (packages/server/src/modules/ob/Customers/
 * ObCustomers.utils.ts) so the date the form shows is the date the engine would compute.
 */
import { addDays, fromIso, toIso } from '@/lib/dates';

export interface PaymentTerm {
  /** Engine id as a string, or a built-in slug when A4 is unavailable. */
  id: string;
  name: string;
  type: 'days' | 'day_of_month';
  dueDays: number | null;
  dayOfMonth: number | null;
  dueNextMonthWithinDays: number | null;
  active: boolean;
  isDefault: boolean;
  /** True for the built-in fallback list: the term is never sent to the engine. */
  builtin?: boolean;
}

const builtin = (id: string, name: string, dueDays: number): PaymentTerm => ({
  id,
  name,
  type: 'days',
  dueDays,
  dayOfMonth: null,
  dueNextMonthWithinDays: null,
  active: true,
  isDefault: false,
  builtin: true,
});

export const BUILTIN_TERMS: PaymentTerm[] = [
  builtin('due_on_receipt', 'Due on receipt', 0),
  builtin('net_15', 'Net 15', 15),
  builtin('net_30', 'Net 30', 30),
  builtin('net_60', 'Net 60', 60),
];

const daysInMonth = (year: number, month0: number) => new Date(year, month0 + 1, 0).getDate();

/** Due date a term gives for an invoice date (both `YYYY-MM-DD`). */
export function dueDateForTerm(invoiceDate: string, term: PaymentTerm | undefined | null): string {
  if (!invoiceDate) return invoiceDate;
  if (!term) return invoiceDate;
  if (term.type === 'day_of_month') {
    const d = fromIso(invoiceDate);
    const day = term.dayOfMonth || 1;
    const within = term.dueNextMonthWithinDays || 0;
    const dayIn = (y: number, m0: number) => new Date(y, m0, Math.min(day, daysInMonth(y, m0)));
    let due = dayIn(d.getFullYear(), d.getMonth());
    const daysUntil = Math.round((due.getTime() - d.getTime()) / 86_400_000);
    if (daysUntil < 0 || daysUntil < within) due = dayIn(d.getFullYear(), d.getMonth() + 1);
    return toIso(due);
  }
  return addDays(invoiceDate, term.dueDays || 0);
}

/**
 * The term a new invoice starts with: the customer's terms, else the company's preferred terms (the same order the
 * engine uses). With engine terms there is no further fallback: no term is chosen (and none is sent) unless the
 * customer, the company or the user set one, and the due date is the invoice date. The built-in list (A4 not
 * installed; never sent) still starts on Net 30 like the Phase 1 form.
 */
export function defaultTermFor(
  terms: PaymentTerm[],
  customerTermId?: string | null,
): PaymentTerm | undefined {
  const active = terms.filter((t) => t.active);
  const chosen = active.find((t) => t.id === customerTermId) ?? active.find((t) => t.isDefault);
  if (chosen) return chosen;
  return active.every((t) => t.builtin) ? active.find((t) => t.name === 'Net 30') : undefined;
}
