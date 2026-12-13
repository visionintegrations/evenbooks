import { Milli, ZERO, milliToNumber, sumMilli } from './money';
import { ReportColumn, ReportRow, transactionTypeLabel } from './report.types';

export interface OpenDocument {
  id: number;
  referenceType: 'SaleInvoice' | 'Bill';
  date: string;
  dueDate: string | null;
  number: string;
  contactId: number;
  contactName: string;
  phone?: string | null;
  /** Total in base currency (thousandths). */
  amount: Milli;
  /** Open balance in base currency (thousandths). */
  open: Milli;
}

export const AGING_BUCKETS = [
  { key: 'current', label: 'Current' },
  { key: 'd1_30', label: '1 - 30 days past due' },
  { key: 'd31_60', label: '31 - 60 days past due' },
  { key: 'd61_90', label: '61 - 90 days past due' },
  { key: 'd91_over', label: '91 or more days past due' },
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days between the due date and the report date (negative = not due). */
export const daysPastDue = (dueDate: string | null, asDate: string): number => {
  if (!dueDate) return 0;
  const due = Date.parse(`${dueDate.slice(0, 10)}T00:00:00Z`);
  const as = Date.parse(`${asDate.slice(0, 10)}T00:00:00Z`);
  return Math.round((as - due) / DAY_MS);
};

export const agingBucket = (days: number) => {
  if (days <= 0) return AGING_BUCKETS[0];
  if (days <= 30) return AGING_BUCKETS[1];
  if (days <= 60) return AGING_BUCKETS[2];
  if (days <= 90) return AGING_BUCKETS[3];
  return AGING_BUCKETS[4];
};

export interface OpenDocumentsOptions {
  asDate: string;
  groupBy: 'contact' | 'aging';
  overdueOnly?: boolean;
  /** Collections report shows the customer's phone. */
  withPhone?: boolean;
}

export const buildOpenDocuments = (
  docs: OpenDocument[],
  opts: OpenDocumentsOptions,
): {
  columns: ReportColumn[];
  rows: ReportRow[];
  totalOpen: Milli;
  totalAmount: Milli;
} => {
  const list = docs
    .filter((d) => d.open > ZERO)
    .map((d) => ({ doc: d, days: daysPastDue(d.dueDate, opts.asDate) }))
    .filter((x) => !opts.overdueOnly || x.days > 0)
    .sort(
      (a, b) =>
        (a.doc.dueDate ?? a.doc.date).localeCompare(
          b.doc.dueDate ?? b.doc.date,
        ) ||
        a.doc.date.localeCompare(b.doc.date) ||
        a.doc.id - b.doc.id,
    );

  const toRow = ({
    doc,
    days,
  }: {
    doc: OpenDocument;
    days: number;
  }): ReportRow => ({
    id: `${doc.referenceType}_${doc.id}`,
    rowType: 'data',
    cells: {
      date: doc.date,
      transaction_type: transactionTypeLabel(doc.referenceType),
      num: doc.number,
      name: doc.contactName,
      ...(opts.withPhone ? { phone: doc.phone ?? '' } : {}),
      due_date: doc.dueDate ?? '',
      past_due: days > 0 ? days : 0,
      amount: milliToNumber(doc.amount),
      open_balance: milliToNumber(doc.open),
    },
    link: { referenceType: doc.referenceType, referenceId: doc.id },
  });

  const groups = new Map<
    string,
    { label: string; order: string; items: typeof list }
  >();
  list.forEach((x) => {
    let key: string;
    let label: string;
    let order: string;
    if (opts.groupBy === 'aging') {
      const b = agingBucket(x.days);
      key = b.key;
      label = b.label;
      order = String(AGING_BUCKETS.findIndex((a) => a.key === b.key));
    } else {
      key = `contact_${x.doc.contactId}`;
      label = x.doc.contactName;
      order = label.toLowerCase();
    }
    const g = groups.get(key) ?? { label, order, items: [] };
    g.items.push(x);
    groups.set(key, g);
  });

  const rows: ReportRow[] = [];
  let totalOpen = ZERO;
  let totalAmount = ZERO;
  [...groups.entries()]
    .sort(([, a], [, b]) => a.order.localeCompare(b.order))
    .forEach(([key, g]) => {
      const open = sumMilli(g.items.map((x) => x.doc.open));
      const amount = sumMilli(g.items.map((x) => x.doc.amount));
      totalOpen += open;
      totalAmount += amount;
      rows.push({
        id: key,
        rowType: 'section',
        cells: { date: g.label },
        children: [
          ...g.items.map(toRow),
          {
            id: `${key}_total`,
            rowType: 'total',
            cells: {
              date: `Total for ${g.label}`,
              amount: milliToNumber(amount),
              open_balance: milliToNumber(open),
            },
          },
        ],
      });
    });
  rows.push({
    id: 'grand_total',
    rowType: 'grand_total',
    cells: {
      date: 'TOTAL',
      amount: milliToNumber(totalAmount),
      open_balance: milliToNumber(totalOpen),
    },
  });

  const columns: ReportColumn[] = [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'transaction_type', label: 'Transaction type', type: 'text' },
    { key: 'num', label: 'No.', type: 'text' },
    {
      key: 'name',
      label: docs[0]?.referenceType === 'Bill' ? 'Vendor' : 'Customer',
      type: 'text',
    },
    ...(opts.withPhone
      ? [{ key: 'phone', label: 'Phone', type: 'text' as const }]
      : []),
    { key: 'due_date', label: 'Due date', type: 'date' },
    { key: 'past_due', label: 'Past due', type: 'number' },
    { key: 'amount', label: 'Amount', type: 'money' },
    { key: 'open_balance', label: 'Open balance', type: 'money' },
  ];
  return { columns, rows, totalOpen, totalAmount };
};
