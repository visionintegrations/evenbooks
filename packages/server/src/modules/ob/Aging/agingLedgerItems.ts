import type { Knex } from 'knex';
import {
  Milli,
  ZERO,
  milliTimesRate,
  toMilli,
} from '@/modules/ob/Reports/money';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { CUSTOMER_DEPOSIT_APPLICATION_REFERENCE } from '@/modules/ob/CustomerDeposits/CustomerDeposits.utils';
import {
  REVALUATION_REVERSAL_TYPE,
  REVALUATION_TYPE,
} from '@/modules/ob/Fx/fx-revaluation';
import {
  currentReportDimensionFilter,
  withReportDimensionFilter,
} from '@/modules/ob/Dimensions/reportDimensionScope';
import {
  OpenDocumentKind,
  asOfDate,
  milliToAmount,
  openDocumentsAsOf,
} from './openDocumentsAsOf';

/**
 * The part of the A/R (A/P) ledger the open invoices (bills) do not explain: unapplied payments,
 * open credit memos and vendor credits, journal lines, contact opening balances, revaluations.
 * The aging summaries add these items to the open documents, so their total is the accrual balance
 * of the A/R (A/P) accounts on the report date.
 *
 * Every ledger row is counted once, under its source transaction. Then
 * - the open balance the report lists is taken off its invoice or bill;
 * - a settlement moves its applied amount from the payment or credit to the document it settles.
 * What is left on a transaction is its open part, dated by the transaction. Moves add up to zero,
 * so open documents + items = ledger, whatever the settlement tables hold.
 */
export interface AgingLedgerItem {
  /** Null: ledger rows posted without a customer or vendor. */
  contactId: number | null;
  date: string;
  /** In home currency; positive increases what is owed, a credit is negative. */
  amount: number;
}

/** Key and name of the row for ledger amounts that belong to no customer (vendor). */
export const UNASSIGNED_CONTACT_ID = 0;
export const UNASSIGNED_CONTACT_NAME = 'Not specified';

/** Ledger rows of one source transaction, contact and date. */
export interface LedgerGroup {
  referenceType: string;
  referenceId: number;
  contactId: number | null;
  date: string;
  /** Signed: positive increases what is owed. */
  amount: Milli;
}

export interface ListedDocument {
  id: number;
  contactId: number;
  date: string;
  dueLocal: Milli;
}

/** `amount` (document currency) of the document settled by the source transaction. */
export interface SettlementLink {
  source: string;
  documentId: number;
  amount: unknown;
  /** The document's own exchange rate: the rate its open balance is listed at. */
  rate: unknown;
  /** The rate the payment or credit was posted at. */
  sourceRate?: unknown;
  /** A payment's whole amount in its currency: its other A/R (A/P) rows are exchange gain or loss. */
  sourceAmount?: unknown;
}

interface Cell {
  contactId: number | null;
  date: string;
  amount: Milli;
}

const KINDS = {
  invoice: {
    accountType: ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE,
    document: 'SaleInvoice',
    /** Transactions whose open part depends on settlements. All others are open in full. */
    settling: [
      'SaleInvoice',
      'PaymentReceive',
      'CreditNote',
      CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
    ],
  },
  bill: {
    accountType: ACCOUNT_TYPE.ACCOUNTS_PAYABLE,
    document: 'Bill',
    settling: ['Bill', 'BillPayment', 'VendorCredit'],
  },
} as const;

const keyOf = (type: string, id: unknown) => `${type}:${Number(id)}`;
const abs = (m: Milli): Milli => (m < ZERO ? -m : m);

/** Leftovers under a cent on a settled transaction come from exchange rate rounding. */
const ROUNDING: Milli = 10n;

/**
 * A credit posts at its own rate and settles at the document's; the final payment takes up the
 * difference. While the document is open that difference is real. Once it is settled the amounts
 * cancel out, so they are netted, and what is left (no payment took it up) goes to the last
 * settlement. Open parts of the payments and credits stay where they are.
 */
function netSettledDifferences(
  cells: Map<string, Cell>,
  posted: Map<string, Milli>,
  links: SettlementLink[],
  documentKey: (id: number) => string,
  openIds: Set<number>,
) {
  const differences = new Map<string, Milli>();
  // Sources that settle the same documents, joined into one group.
  const parents = new Map<string, string>();
  const rootOf = (key: string): string => {
    let root = key;
    while (parents.get(root) !== root) root = parents.get(root);
    parents.set(key, root);
    return root;
  };
  const firstSource = new Map<string, string>();

  for (const link of links) {
    const source = cells.get(link.source);
    if (!source || !cells.has(documentKey(link.documentId))) continue;
    if (link.sourceRate === undefined) continue;
    const isPayment = link.sourceAmount !== undefined;
    const settled = !openIds.has(link.documentId);
    // A payment's gain or loss row covers all its documents, so all of them are weighed against it.
    if (settled || isPayment) {
      const start =
        differences.get(link.source) ??
        (isPayment
          ? posted.get(link.source) +
            milliTimesRate(link.sourceAmount, link.sourceRate)
          : ZERO);
      differences.set(
        link.source,
        start +
          milliTimesRate(link.amount, link.rate) -
          milliTimesRate(link.amount, link.sourceRate),
      );
    }
    if (!settled) continue;
    if (!parents.has(link.source)) parents.set(link.source, link.source);
    const group = `${link.documentId}:${source.contactId}`;
    const first = firstSource.get(group);
    if (first) parents.set(rootOf(link.source), rootOf(first));
    else firstSource.set(group, link.source);
  }

  const groups = new Map<string, { sum: Milli; last: Cell }>();
  for (const key of parents.keys()) {
    const cell = cells.get(key);
    const difference = differences.get(key) ?? ZERO;
    cell.amount -= difference;
    const root = rootOf(key);
    const group = groups.get(root);
    if (!group) groups.set(root, { sum: difference, last: cell });
    else {
      group.sum += difference;
      if (cell.date > group.last.date) group.last = cell;
    }
  }
  for (const { sum, last } of groups.values()) last.amount += sum;
}

/**
 * A revaluation is reversed the next day: once both are in the period they cancel out. One run
 * covers many contacts, so the pair is matched by run and contact.
 */
function netRevaluations(rows: LedgerGroup[]): LedgerGroup[] {
  const isRevaluation = (type: string) =>
    type === REVALUATION_TYPE || type === REVALUATION_REVERSAL_TYPE;
  const pairs = new Map<string, LedgerGroup[]>();
  for (const row of rows) {
    if (!isRevaluation(row.referenceType)) continue;
    const key = `${row.referenceId}:${row.contactId}`;
    pairs.set(key, [...(pairs.get(key) ?? []), row]);
  }
  const netted = [...pairs.values()].flatMap((group) => {
    const reversal = group.find(
      (r) => r.referenceType === REVALUATION_REVERSAL_TYPE,
    );
    if (
      !reversal ||
      group.every((r) => r.referenceType === reversal.referenceType)
    )
      return group;
    return [
      { ...reversal, amount: group.reduce((s, r) => s + r.amount, ZERO) },
    ];
  });
  return [...rows.filter((r) => !isRevaluation(r.referenceType)), ...netted];
}

export function buildAgingLedgerItems(input: {
  kind: OpenDocumentKind;
  asOf: string;
  /** Every A/R (A/P) ledger row up to the date, whatever the report filters. */
  ledger: LedgerGroup[];
  /** What the branch, class and location filters let through; null when there is no such filter. */
  scope: {
    /** The A/R (A/P) rows that match. */
    rows: LedgerGroup[];
    /** Payments and credits with any matching ledger row, like the listed documents. */
    transactions: Array<{ referenceType: string; referenceId: number }>;
  } | null;
  documents: ListedDocument[];
  links: SettlementLink[];
  /** Refunds and write-offs, to the transaction they reopen or settle. */
  owners: Map<string, string>;
}): AgingLedgerItem[] {
  const { document, settling } = KINDS[input.kind];
  const isSettling = (type: string) =>
    (settling as readonly string[]).includes(type);

  const cells = new Map<string, Cell>();
  for (const g of input.ledger) {
    if (!isSettling(g.referenceType)) continue;
    const key = keyOf(g.referenceType, g.referenceId);
    const cell = cells.get(key);
    if (cell) {
      cell.amount += g.amount;
      // An exchange gain or loss line may carry no contact: it follows its payment.
      cell.contactId ??= g.contactId;
    } else {
      cells.set(key, {
        contactId: g.contactId,
        date: g.date,
        amount: g.amount,
      });
    }
  }
  const posted = new Map([...cells].map(([key, c]) => [key, c.amount]));
  const ownerCell = (g: LedgerGroup) =>
    cells.get(input.owners.get(keyOf(g.referenceType, g.referenceId)) ?? '');

  for (const g of input.ledger) {
    const owner = isSettling(g.referenceType) ? undefined : ownerCell(g);
    if (owner) owner.amount += g.amount;
  }
  for (const d of input.documents) {
    const key = keyOf(document, d.id);
    const cell = cells.get(key) ?? {
      contactId: d.contactId,
      date: d.date,
      amount: ZERO,
    };
    cell.amount -= d.dueLocal;
    cells.set(key, cell);
  }
  for (const link of input.links) {
    const source = cells.get(link.source);
    const target = cells.get(keyOf(document, link.documentId));
    // A voided transaction, or one dated after the report, has no ledger rows here.
    if (!source || !target) continue;
    const amount = milliTimesRate(link.amount, link.rate);
    source.amount += amount;
    target.amount -= amount;
  }

  netSettledDifferences(
    cells,
    posted,
    input.links,
    (id) => keyOf(document, id),
    new Set(input.documents.map((d) => d.id)),
  );

  const inScope = input.scope
    ? new Set(
        input.scope.transactions.map((t) =>
          keyOf(t.referenceType, t.referenceId),
        ),
      )
    : null;
  const items: AgingLedgerItem[] = [];
  const add = (contactId: number | null, date: string, amount: Milli) => {
    if (amount !== ZERO) {
      items.push({ contactId, date, amount: milliToAmount(amount) });
    }
  };
  const rounding = new Map<number | null, Milli>();
  for (const [key, cell] of cells) {
    if (inScope && !inScope.has(key)) continue;
    if (abs(cell.amount) < ROUNDING) {
      const sum = rounding.get(cell.contactId) ?? ZERO;
      rounding.set(cell.contactId, sum + cell.amount);
    } else {
      add(cell.contactId, cell.date, cell.amount);
    }
  }
  for (const [contactId, sum] of rounding) {
    // Kept, so the report total stays equal to the ledger.
    add(contactId, input.asOf, sum);
  }
  const standalone = (input.scope?.rows ?? input.ledger).filter(
    (g) => !isSettling(g.referenceType) && !ownerCell(g),
  );
  for (const g of netRevaluations(standalone)) {
    add(g.contactId, g.date, g.amount);
  }
  return items;
}

async function settlementLinks(
  db: Knex,
  kind: OpenDocumentKind,
  asOf: string,
): Promise<{ links: SettlementLink[]; owners: Map<string, string> }> {
  const links: SettlementLink[] = [];
  const owners = new Map<string, string>();
  const readLinks = async (type: string, query: any, sign = 1) => {
    for (const r of await query) {
      links.push({
        source: keyOf(type, r.sourceId),
        documentId: Number(r.documentId),
        amount: sign * Number(r.amount),
        rate: r.rate,
        // Deposit applications select no rate: they post at the invoice's.
        ...('sourceRate' in r ? { sourceRate: r.sourceRate ?? 1 } : {}),
        ...(r.sourceAmount !== undefined && r.sourceAmount !== null
          ? { sourceAmount: r.sourceAmount }
          : {}),
      });
    }
  };
  const readOwners = async (type: string, ownerType: string, query: any) => {
    for (const r of await query) {
      owners.set(keyOf(type, r.id), keyOf(ownerType, r.ownerId));
    }
  };

  if (kind === 'bill') {
    await readLinks(
      'BillPayment',
      db('bills_payments_entries as e')
        .join('bills as d', 'd.id', 'e.bill_id')
        .join('bills_payments as p', 'p.id', 'e.bill_payment_id')
        .where('d.bill_date', '<=', asOf)
        .select(
          'p.exchange_rate as sourceRate',
          'p.amount as sourceAmount',
          'e.bill_payment_id as sourceId',
          'e.bill_id as documentId',
          'e.payment_amount as amount',
          'd.exchange_rate as rate',
        ),
    );
    await readLinks(
      'VendorCredit',
      db('vendor_credit_applied_bill as e')
        .join('bills as d', 'd.id', 'e.bill_id')
        .join('vendor_credits as c', 'c.id', 'e.vendor_credit_id')
        .where('d.bill_date', '<=', asOf)
        .select(
          'c.exchange_rate as sourceRate',
          'e.vendor_credit_id as sourceId',
          'e.bill_id as documentId',
          'e.amount as amount',
          'd.exchange_rate as rate',
        ),
    );
    await readOwners(
      'RefundVendorCredit',
      'VendorCredit',
      db('refund_vendor_credit_transactions').select(
        'id',
        'vendor_credit_id as ownerId',
      ),
    );
    return { links, owners };
  }

  await readLinks(
    'PaymentReceive',
    db('payment_receives_entries as e')
      .join('sales_invoices as d', 'd.id', 'e.invoice_id')
      .join('payment_receives as p', 'p.id', 'e.payment_receive_id')
      .where('d.invoice_date', '<=', asOf)
      .select(
        'p.exchange_rate as sourceRate',
        'p.amount as sourceAmount',
        'e.payment_receive_id as sourceId',
        'e.invoice_id as documentId',
        'e.payment_amount as amount',
        'd.exchange_rate as rate',
      ),
  );
  await readLinks(
    'CreditNote',
    db('credit_note_applied_invoice as e')
      .join('sales_invoices as d', 'd.id', 'e.invoice_id')
      .join('credit_notes as c', 'c.id', 'e.credit_note_id')
      .where('d.invoice_date', '<=', asOf)
      .select(
        'c.exchange_rate as sourceRate',
        'e.credit_note_id as sourceId',
        'e.invoice_id as documentId',
        'e.amount as amount',
        'd.exchange_rate as rate',
      ),
  );
  await readLinks(
    CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
    db('ob_customer_deposit_allocations as a')
      .join('sales_invoices as d', 'd.id', 'a.invoice_id')
      .where('a.type', 'invoice')
      .whereNull('a.voided_at')
      .select(
        'a.id as sourceId',
        'a.invoice_id as documentId',
        'a.amount as amount',
        'd.exchange_rate as rate',
      ),
  );
  // An online refund reopens the invoice by its applied part; the payment's entries stay as they were.
  await readLinks(
    'PaymentReceive',
    db('ob_payment_refunds as r')
      .join('ob_payment_intents as i', 'i.id', 'r.intent_id')
      .join('sales_invoices as d', 'd.id', 'i.invoice_id')
      .join('payment_receives as p', 'p.id', 'r.payment_received_id')
      .where('r.kind', 'document')
      .where('r.status', 'succeeded')
      .where('r.refund_date', '<=', asOf)
      .select(
        'p.exchange_rate as sourceRate',
        'p.amount as sourceAmount',
        'r.payment_received_id as sourceId',
        'i.invoice_id as documentId',
        'r.applied_part as amount',
        'd.exchange_rate as rate',
      ),
    -1,
  );
  await readOwners(
    'ObPaymentRefund',
    'PaymentReceive',
    db('ob_payment_refunds')
      .where('kind', 'document')
      .where('status', 'succeeded')
      .select('id', 'payment_received_id as ownerId'),
  );
  await readOwners(
    'RefundCreditNote',
    'CreditNote',
    db('refund_credit_note_transactions').select(
      'id',
      'credit_note_id as ownerId',
    ),
  );
  await readOwners(
    'InvoiceWriteOff',
    'SaleInvoice',
    db('sales_invoices')
      .whereNotNull('writtenoff_at')
      .select('id', 'id as ownerId'),
  );
  return { links, owners };
}

/**
 * Loads the items for a report. `documents` are the open documents the report lists. With a
 * branch, class or location filter an item belongs to the report when its own transaction does:
 * a payment of one branch applied to an invoice of another is settled in both.
 */
export async function loadAgingLedgerItems(args: {
  kind: OpenDocumentKind;
  asOf: string;
  documentModel: any;
  accountModel: any;
  transactionModel: any;
  documents: any[];
  branchesIds?: number[] | null;
}): Promise<AgingLedgerItem[]> {
  const { kind, asOf, documentModel, transactionModel } = args;
  const { accountType } = KINDS[kind];
  const accounts = await args.accountModel.query().where({ accountType });
  const accountIds = accounts.map((a: any) => a.id);

  const accrualRows = (branchesIds?: number[] | null) => {
    const query = transactionModel
      .query()
      .modify('filterByBasis', AccountingBasis.Accrual)
      .where('date', '<=', asOf);
    if (branchesIds?.length) query.modify('filterByBranches', branchesIds);
    return query;
  };
  const readLedger = async (branchesIds?: number[] | null) => {
    if (!accountIds.length) return [];
    const rows: any[] = await accrualRows(branchesIds)
      .whereIn('accountId', accountIds)
      .groupBy('referenceType', 'referenceId', 'contactId', 'date')
      .select('referenceType', 'referenceId', 'contactId', 'date')
      .sum('debit as debit')
      .sum('credit as credit');
    return rows.map((r): LedgerGroup => {
      const net = toMilli(r.debit) - toMilli(r.credit);
      return {
        referenceType: r.referenceType,
        referenceId: Number(r.referenceId),
        contactId: r.contactId ? Number(r.contactId) : null,
        date: asOfDate(r.date),
        amount: kind === 'invoice' ? net : -net,
      };
    });
  };

  const dimensionFilter = currentReportDimensionFilter();
  const filtered = !!dimensionFilter || !!args.branchesIds?.length;
  const unfiltered = <T>(fn: () => Promise<T>): Promise<T> =>
    dimensionFilter ? withReportDimensionFilter(null, fn) : fn();

  const scope = filtered
    ? {
        rows: await readLedger(args.branchesIds),
        transactions: await accrualRows(args.branchesIds)
          .whereIn('referenceType', [...KINDS[kind].settling])
          .groupBy('referenceType', 'referenceId')
          .select('referenceType', 'referenceId'),
      }
    : null;
  const ledger = await unfiltered(() => readLedger());
  const documents = filtered
    ? await unfiltered(() => openDocumentsAsOf(documentModel, kind, asOf))
    : args.documents;

  return buildAgingLedgerItems({
    kind,
    asOf,
    ledger,
    scope,
    documents: documents.map((d) => ({
      id: Number(d.id),
      contactId: Number(kind === 'invoice' ? d.customerId : d.vendorId),
      date: asOfDate(kind === 'invoice' ? d.invoiceDate : d.billDate),
      dueLocal: toMilli(d.dueAmountLocal),
    })),
    ...(await settlementLinks(documentModel.knex(), kind, asOf)),
  });
}

/**
 * Items by contact id. Those of no listed contact (no contact, or a contact of the other kind) go
 * under `UNASSIGNED_CONTACT_ID`, so the report total still equals the ledger.
 */
export function groupItemsByContact(
  items: AgingLedgerItem[],
  contacts: Array<{ id: number }>,
): Record<number, AgingLedgerItem[]> {
  const ids = new Set(contacts.map((c) => Number(c.id)));
  const map: Record<number, AgingLedgerItem[]> = {};
  for (const item of items) {
    const id = ids.has(item.contactId) ? item.contactId : UNASSIGNED_CONTACT_ID;
    (map[id] ??= []).push(item);
  }
  return map;
}
