import type { Knex } from 'knex';
import * as moment from 'moment';
import { Milli, ZERO, toMilli } from '@/modules/ob/Reports/money';
import { daysPastDue } from '@/modules/ob/Reports/openDocuments';

/**
 * Open invoices and bills as of a date, shared by A/R and A/P aging, Open Invoices / Unpaid Bills
 * and customer statements.
 *
 * A document stores running settled totals (`payment_amount`, `credited_amount`,
 * `writtenoff_amount`), which include settlements dated after the report date. Those are taken back
 * out here, each at the date its ledger entry carries: payments, customer deposit applications,
 * online refunds and write-offs at their own date; credit applications at the credit's date
 * (applying a credit posts nothing).
 */
export type OpenDocumentKind = 'invoice' | 'bill';

export interface LaterSettlements {
  /** Net change of `payment_amount` after the date (negative: a refund reopened the invoice). */
  payments: Milli;
  credits: Milli;
}

interface SettlementSource {
  field: keyof LaterSettlements;
  sign: 1n | -1n;
  /** Rows of { docId, amount } dated after the date. */
  rows: (db: Knex, asOf: string) => any;
  /** The column holding the document id, so a contact filter can reach it. */
  docColumn: string;
}

const DOCUMENTS = {
  invoice: {
    table: 'sales_invoices',
    date: 'invoice_date',
    contact: 'customer_id',
  },
  bill: { table: 'bills', date: 'bill_date', contact: 'vendor_id' },
} as const;

/** Settlements kept in a child table, dated by its parent document. */
const entriesSource = (
  kind: OpenDocumentKind,
  field: SettlementSource['field'],
  cfg: {
    entries: string;
    parent: string;
    parentId: string;
    date: string;
    docId: string;
    amount: string;
  },
): SettlementSource => ({
  field,
  sign: 1n,
  docColumn: `e.${cfg.docId}`,
  rows: (db, asOf) =>
    db(`${cfg.entries} as e`)
      .join(`${cfg.parent} as p`, 'p.id', `e.${cfg.parentId}`)
      .join(`${DOCUMENTS[kind].table} as d`, 'd.id', `e.${cfg.docId}`)
      .where(`p.${cfg.date}`, '>', asOf)
      .where(`d.${DOCUMENTS[kind].date}`, '<=', asOf)
      .select(`e.${cfg.docId} as docId`, `e.${cfg.amount} as amount`),
});

const SETTLEMENTS: Record<OpenDocumentKind, SettlementSource[]> = {
  invoice: [
    entriesSource('invoice', 'payments', {
      entries: 'payment_receives_entries',
      parent: 'payment_receives',
      parentId: 'payment_receive_id',
      date: 'payment_date',
      docId: 'invoice_id',
      amount: 'payment_amount',
    }),
    entriesSource('invoice', 'credits', {
      entries: 'credit_note_applied_invoice',
      parent: 'credit_notes',
      parentId: 'credit_note_id',
      date: 'credit_note_date',
      docId: 'invoice_id',
      amount: 'amount',
    }),
    {
      field: 'payments',
      sign: 1n,
      docColumn: 'a.invoice_id',
      rows: (db, asOf) =>
        db('ob_customer_deposit_allocations as a')
          .where('a.type', 'invoice')
          .whereNull('a.voided_at')
          .where('a.date', '>', asOf)
          .select('a.invoice_id as docId', 'a.amount as amount'),
    },
    {
      // An online refund lowers `payment_amount` by its applied part, on the refund date.
      field: 'payments',
      sign: -1n,
      docColumn: 'i.invoice_id',
      rows: (db, asOf) =>
        db('ob_payment_refunds as r')
          .join('ob_payment_intents as i', 'i.id', 'r.intent_id')
          .where('r.kind', 'document')
          .where('r.status', 'succeeded')
          .where('r.refund_date', '>', asOf)
          .select('i.invoice_id as docId', 'r.applied_part as amount'),
    },
  ],
  bill: [
    entriesSource('bill', 'payments', {
      entries: 'bills_payments_entries',
      parent: 'bills_payments',
      parentId: 'bill_payment_id',
      date: 'payment_date',
      docId: 'bill_id',
      amount: 'payment_amount',
    }),
    entriesSource('bill', 'credits', {
      entries: 'vendor_credit_applied_bill',
      parent: 'vendor_credits',
      parentId: 'vendor_credit_id',
      date: 'vendor_credit_date',
      docId: 'bill_id',
      amount: 'amount',
    }),
  ],
};

export const asOfDate = (value?: Date | string | null): string =>
  moment(value ?? undefined).format('YYYY-MM-DD');

/**
 * Settlements dated after `asOf`, per document id. With `contactIds`, only those of documents of
 * these customers or vendors are read; the documents asked for later are the same ones, so the
 * result for them is unchanged.
 */
export async function settlementsAfter(
  db: Knex,
  kind: OpenDocumentKind,
  asOf: string,
  contactIds?: number[] | null,
): Promise<Map<number, LaterSettlements>> {
  const map = new Map<number, LaterSettlements>();
  for (const source of SETTLEMENTS[kind]) {
    let query = source.rows(db, asOf);
    if (contactIds) {
      query = query.whereIn(
        source.docColumn,
        db(DOCUMENTS[kind].table)
          .select('id')
          .whereIn(DOCUMENTS[kind].contact, contactIds),
      );
    }
    for (const row of await query) {
      const id = Number(row.docId);
      const entry = map.get(id) ?? { payments: ZERO, credits: ZERO };
      entry[source.field] += source.sign * toMilli(row.amount);
      map.set(id, entry);
    }
  }
  return map;
}

export const milliToAmount = (milli: Milli): number => {
  const abs = milli < ZERO ? -milli : milli;
  const text = `${abs / 1000n}.${String(abs % 1000n).padStart(3, '0')}`;
  return Number(milli < ZERO ? `-${text}` : text);
};

/**
 * Rewinds the settled totals of a loaded document to `asOf`, so its `dueAmount` getters read the
 * balance on that date. The instance is for reporting only: never save it.
 */
export function applyAsOfBalance(
  doc: any,
  later: LaterSettlements | undefined,
  asOf: string,
): void {
  if (later?.payments) {
    doc.paymentAmount = milliToAmount(
      toMilli(doc.paymentAmount) - later.payments,
    );
  }
  if (later?.credits) {
    doc.creditedAmount = milliToAmount(
      toMilli(doc.creditedAmount) - later.credits,
    );
  }
  if (doc.writtenoffAt && asOfDate(doc.writtenoffAt) > asOf) {
    doc.writtenoffAmount = 0;
  }
}

/** Posted documents dated on or before `asOf` that are open now or were settled after it. */
export function openDocumentsAsOfQuery(
  query: any,
  kind: OpenDocumentKind,
  asOf: string,
  settledLaterIds: number[],
): any {
  const invoice = kind === 'invoice';
  const model = query.modelClass();
  return query
    .modify(invoice ? 'delivered' : 'opened')
    .where(invoice ? 'invoiceDate' : 'billDate', '<=', asOf)
    .where((b: any) => {
      // The due amount on the full total; the `dueInvoices`/`dueBills` modifiers leave tax out.
      b.where(model.dueAmountLocalExpression(), '>', 0);
      if (settledLaterIds.length) b.orWhereIn('id', settledLaterIds);
      if (invoice) b.orWhere('writtenoffAt', '>', asOf);
    });
}

/**
 * The invoices or bills open on `asOf`, with balances as of that date.
 * `scope` adds the caller's filters (contacts, branches). Pass the same contact ids as
 * `contactIds` so only their settlements are read.
 */
export async function openDocumentsAsOf<T = any>(
  model: any,
  kind: OpenDocumentKind,
  asOf: string,
  scope: (query: any) => void = () => undefined,
  contactIds?: number[] | null,
): Promise<T[]> {
  const later = await settlementsAfter(model.knex(), kind, asOf, contactIds);
  const docs: any[] = await openDocumentsAsOfQuery(model.query(), kind, asOf, [
    ...later.keys(),
  ]).onBuild(scope);
  docs.forEach((doc) => applyAsOfBalance(doc, later.get(doc.id), asOf));
  return docs.filter((doc) => toMilli(doc.dueAmount) > ZERO);
}

/** Days past due on `asOf`, by calendar day (0 or less: not overdue). */
export const overdueDaysAsOf = (
  dueDate: Date | string | null | undefined,
  asOf: string,
): number => daysPastDue(dueDate ? asOfDate(dueDate) : null, asOf);

export const splitByDueDate = <T extends { dueDate?: any }>(
  docs: T[],
  asOf: string,
): { current: T[]; overdue: T[] } => {
  const isOverdue = (d: T) => overdueDaysAsOf(d.dueDate, asOf) > 0;
  return {
    current: docs.filter((d) => !isOverdue(d)),
    overdue: docs.filter(isOverdue),
  };
};

/**
 * The part of each customer credit used after `asOf`: applied to invoices dated after it, or
 * refunded after it. It was still open credit on that date.
 */
export async function creditUsesAfter(
  db: Knex,
  kind: 'payment' | 'credit_note',
  ids: number[],
  asOf: string,
): Promise<Map<number, Milli>> {
  const map = new Map<number, Milli>();
  if (!ids.length) return map;
  const cfg =
    kind === 'payment'
      ? {
          entries: 'payment_receives_entries',
          id: 'payment_receive_id',
          amount: 'payment_amount',
        }
      : {
          entries: 'credit_note_applied_invoice',
          id: 'credit_note_id',
          amount: 'amount',
        };
  const rows: any[] = [
    ...(await db(`${cfg.entries} as e`)
      .join('sales_invoices as d', 'd.id', 'e.invoice_id')
      .whereIn(`e.${cfg.id}`, ids)
      .where('d.invoice_date', '>', asOf)
      .select(`e.${cfg.id} as docId`, `e.${cfg.amount} as amount`)),
  ];
  if (kind === 'credit_note') {
    rows.push(
      ...(await db('refund_credit_note_transactions as r')
        .whereIn('r.credit_note_id', ids)
        .where('r.date', '>', asOf)
        .select('r.credit_note_id as docId', 'r.amount as amount')),
    );
  }
  for (const r of rows) {
    const id = Number(r.docId);
    map.set(id, (map.get(id) ?? ZERO) + toMilli(r.amount));
  }
  return map;
}
