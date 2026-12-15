import type { InvoiceSummary } from '@/data/types';
import type { MoneyBarSegment } from '@/features/customers/MoneyBar';

export type InvoiceSegment = 'overdue' | 'notDue' | 'paid';

export const INVOICE_SEGMENTS: InvoiceSegment[] = ['overdue', 'notDue', 'paid'];

export const isInvoiceSegment = (v: unknown): v is InvoiceSegment =>
  typeof v === 'string' && (INVOICE_SEGMENTS as string[]).includes(v);

/** Which money-bar segment an invoice falls in on `today` (yyyy-mm-dd); null for a zero invoice. */
export const inSegment: Record<InvoiceSegment, (i: InvoiceSummary, today: string) => boolean> = {
  overdue: (i, today) => i.balance > 0 && i.dueDate < today,
  notDue: (i, today) => i.balance > 0 && i.dueDate >= today,
  paid: (i) => i.total > 0 && i.balance <= 0,
};

/**
 * The Invoices money bar (spec 4.5): Unpaid (Overdue, Not due yet) by open balance, Paid by total. Shared by the
 * Invoices list and Sales Overview so both always show the same figures.
 */
export function invoiceSegments(all: InvoiceSummary[], today: string): MoneyBarSegment<InvoiceSegment>[] {
  const seg = (
    id: InvoiceSegment,
    group: string,
    label: string,
    tone: MoneyBarSegment<InvoiceSegment>['tone'],
  ) => {
    const rows = all.filter((i) => inSegment[id](i, today));
    const amount = rows.reduce((s, i) => s + (id === 'paid' ? i.total : i.balance), 0);
    return { id, group, label, tone, amount, count: rows.length };
  };
  return [
    seg('overdue', 'Unpaid', 'Overdue', 'danger'),
    seg('notDue', 'Unpaid', 'Not due yet', 'warning'),
    seg('paid', 'Paid', 'Paid', 'positive'),
  ];
}
