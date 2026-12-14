/**
 * Evenbooks (A1): every posting document type that can be voided, described as data so one
 * service voids them all. Table and column names are camelCase; the tenant knex maps them to
 * the engine's snake_case columns. See docs/evenbooks/design/a1-void-and-closing-date.md.
 */
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';

export interface VoidLineTable {
  table: string;
  foreignKey: string;
  where?: Record<string, unknown>;
  zeroColumns: string[];
}

/** Payment-style documents whose lines raised `targetColumn` on another document. */
export interface VoidUnapplyLines {
  table: string;
  foreignKey: string;
  targetForeignKey: string;
  amountColumn: string;
  targetTable: string;
  targetColumn: string;
}

/** Refund-style documents that raised `targetColumn` on their parent document. */
export interface VoidUnapplyParent {
  parentKey: string;
  amountColumn: string;
  targetTable: string;
  targetColumn: string;
}

export interface VoidDocumentDescriptor {
  /** Stable document type key; also the engine's GL `reference_type`. */
  type: string;
  /** API route prefix (without `/api`), e.g. `sale-invoices`. */
  route: string;
  table: string;
  glTypes: string[];
  dateColumn: string;
  /** Column that is non-null once posted; `null` means always posted. */
  postedColumn: string | null;
  lockGroup: TransactionsLockingGroup;
  abilitySubject: string;
  /** Actions on `abilitySubject` the void route requires, all of them (default: Delete). */
  voidAbilities?: string[];
  numberColumn?: string;
  amountColumn?: string;
  /** Engine inventory `transaction_type`, when the document moves stock. */
  inventoryType?: string;
  zeroColumns: string[];
  lines: VoidLineTable[];
  unapplyLines?: VoidUnapplyLines;
  unapplyParent?: VoidUnapplyParent;
  /** Rows in other tables whose presence blocks the void (checked in the void transaction). */
  dependantRows?: VoidDependantRow[];
  /** Returns a reason when dependants block the void, else null. */
  dependants?: (doc: Record<string, any>) => string | null;
}

const positive = (v: unknown) => Number(v || 0) > 0;

/**
 * A table whose rows block the void when `foreignKey` equals `value(id)` (default: the id).
 * Tables the tenant does not have yet are skipped.
 */
export interface VoidDependantRow {
  table: string;
  foreignKey: string;
  value?: (id: number) => string | number;
  /** M7d: extra column filters (e.g. only live refund documents). */
  where?: Record<string, unknown>;
  message: string;
}

/** A5: a payment or receipt held by a live bank deposit line (unique `activeSourceKey`). */
const inBankDeposit = (sourceType: string, noun: string): VoidDependantRow => ({
  table: 'obBankDepositLines',
  foreignKey: 'activeSourceKey',
  value: (id) => `${sourceType}:${id}`,
  message: `The ${noun} is included in a bank deposit. Void the deposit or remove the ${noun} from it first.`,
});

/** P4b (D3): a credit note or refund owned by a live refund receipt is voided through it. */
const inRefundReceipt = (foreignKey: string): VoidDependantRow => ({
  table: 'obRefundReceipts',
  foreignKey,
  where: { voidedAt: null },
  message:
    'This is part of a refund receipt. Open the refund receipt and void it instead.',
});

const itemEntries = (referenceType: string): VoidLineTable => ({
  table: 'itemsEntries',
  foreignKey: 'referenceId',
  where: { referenceType },
  zeroColumns: ['rate', 'discount'],
});

export const VOID_DOCUMENTS: VoidDocumentDescriptor[] = [
  {
    type: 'SaleInvoice',
    route: 'sale-invoices',
    table: 'salesInvoices',
    glTypes: ['SaleInvoice'],
    dateColumn: 'invoiceDate',
    postedColumn: 'deliveredAt',
    lockGroup: TransactionsLockingGroup.Sales,
    abilitySubject: 'SaleInvoice',
    numberColumn: 'invoiceNo',
    amountColumn: 'balance',
    inventoryType: 'SaleInvoice',
    zeroColumns: ['balance', 'discount', 'adjustment', 'taxAmountWithheld'],
    lines: [itemEntries('SaleInvoice')],
    dependants: (d) =>
      positive(d.paymentAmount)
        ? 'The invoice has payments applied. Void the payments first.'
        : positive(d.creditedAmount)
          ? 'The invoice has credit notes applied. Remove the credits first.'
          : d.writtenoffAt
            ? 'The invoice is written off. Cancel the write-off first.'
            : null,
  },
  {
    type: 'SaleReceipt',
    route: 'sale-receipts',
    table: 'salesReceipts',
    glTypes: ['SaleReceipt'],
    dateColumn: 'receiptDate',
    postedColumn: 'closedAt',
    lockGroup: TransactionsLockingGroup.Sales,
    abilitySubject: 'SaleReceipt',
    numberColumn: 'receiptNumber',
    amountColumn: 'amount',
    inventoryType: 'SaleReceipt',
    // Evenbooks P4a: tax columns (D1) zero with the rest.
    zeroColumns: ['amount', 'discount', 'adjustment', 'taxAmountWithheld'],
    lines: [itemEntries('SaleReceipt')],
    dependantRows: [inBankDeposit('sale_receipt', 'receipt')],
  },
  {
    type: 'PaymentReceive',
    route: 'payments-received',
    table: 'paymentReceives',
    glTypes: ['PaymentReceive'],
    dateColumn: 'paymentDate',
    postedColumn: null,
    lockGroup: TransactionsLockingGroup.Sales,
    abilitySubject: 'PaymentReceive',
    numberColumn: 'paymentReceiveNo',
    amountColumn: 'amount',
    zeroColumns: ['amount'],
    lines: [
      {
        table: 'paymentReceivesEntries',
        foreignKey: 'paymentReceiveId',
        zeroColumns: ['paymentAmount'],
      },
    ],
    unapplyLines: {
      table: 'paymentReceivesEntries',
      foreignKey: 'paymentReceiveId',
      targetForeignKey: 'invoiceId',
      amountColumn: 'paymentAmount',
      targetTable: 'salesInvoices',
      targetColumn: 'paymentAmount',
    },
    dependantRows: [
      inBankDeposit('payment_received', 'payment'),
      // M7d (D7): a partial online refund posted a refund document against this payment.
      {
        table: 'obPaymentRefunds',
        foreignKey: 'paymentReceivedId',
        where: { kind: 'document', status: 'succeeded' },
        message: 'This payment has refunds recorded against it.',
      },
    ],
  },
  {
    type: 'CreditNote',
    route: 'credit-notes',
    table: 'creditNotes',
    glTypes: ['CreditNote'],
    dateColumn: 'creditNoteDate',
    postedColumn: 'openedAt',
    lockGroup: TransactionsLockingGroup.Sales,
    abilitySubject: 'CreditNote',
    numberColumn: 'creditNoteNumber',
    amountColumn: 'amount',
    inventoryType: 'CreditNote',
    // Evenbooks P4a: tax columns (D1) zero with the rest.
    zeroColumns: ['amount', 'discount', 'adjustment', 'taxAmountWithheld'],
    lines: [itemEntries('CreditNote')],
    dependantRows: [inRefundReceipt('creditNoteId')],
    dependants: (d) =>
      positive(d.refundedAmount) || positive(d.invoicesAmount)
        ? 'The credit note is refunded or applied to invoices. Remove those first.'
        : null,
  },
  {
    type: 'RefundCreditNote',
    route: 'credit-notes/refunds',
    table: 'refundCreditNoteTransactions',
    glTypes: ['RefundCreditNote'],
    dateColumn: 'date',
    postedColumn: null,
    lockGroup: TransactionsLockingGroup.Sales,
    abilitySubject: 'CreditNote',
    // Same as creating or deleting a refund (Refund), plus the void's Delete.
    voidAbilities: ['Delete', 'Refund'],
    numberColumn: 'referenceNo',
    amountColumn: 'amount',
    zeroColumns: ['amount'],
    lines: [],
    dependantRows: [inRefundReceipt('refundCreditNoteId')],
    unapplyParent: {
      parentKey: 'creditNoteId',
      amountColumn: 'amount',
      targetTable: 'creditNotes',
      targetColumn: 'refundedAmount',
    },
  },
  {
    type: 'Bill',
    route: 'bills',
    table: 'bills',
    glTypes: ['Bill'],
    dateColumn: 'billDate',
    postedColumn: 'openedAt',
    lockGroup: TransactionsLockingGroup.Purchases,
    abilitySubject: 'Bill',
    numberColumn: 'billNumber',
    amountColumn: 'amount',
    inventoryType: 'Bill',
    zeroColumns: ['amount', 'discount', 'adjustment', 'taxAmountWithheld'],
    lines: [itemEntries('Bill')],
    dependantRows: [
      {
        table: 'billLocatedCosts',
        foreignKey: 'billId',
        message:
          'Landed costs from another bill or expense are allocated to this bill. Remove them first.',
      },
    ],
    dependants: (d) =>
      positive(d.paymentAmount)
        ? 'The bill has payments applied. Void the payments first.'
        : positive(d.creditedAmount)
          ? 'The bill has vendor credits applied. Remove the credits first.'
          : positive(d.allocatedCostAmount)
            ? 'Landed costs from this bill are allocated to other bills. Remove them first.'
            : positive(d.invoicedAmount)
              ? 'The bill has been billed to a customer.'
              : null,
  },
  {
    type: 'BillPayment',
    route: 'bill-payments',
    table: 'billsPayments',
    glTypes: ['BillPayment'],
    dateColumn: 'paymentDate',
    postedColumn: null,
    lockGroup: TransactionsLockingGroup.Purchases,
    abilitySubject: 'PaymentMade',
    numberColumn: 'paymentNumber',
    amountColumn: 'amount',
    zeroColumns: ['amount'],
    lines: [
      {
        table: 'billsPaymentsEntries',
        foreignKey: 'billPaymentId',
        zeroColumns: ['paymentAmount'],
      },
    ],
    unapplyLines: {
      table: 'billsPaymentsEntries',
      foreignKey: 'billPaymentId',
      targetForeignKey: 'billId',
      amountColumn: 'paymentAmount',
      targetTable: 'bills',
      targetColumn: 'paymentAmount',
    },
  },
  {
    type: 'VendorCredit',
    route: 'vendor-credits',
    table: 'vendorCredits',
    glTypes: ['VendorCredit'],
    dateColumn: 'vendorCreditDate',
    postedColumn: 'openedAt',
    lockGroup: TransactionsLockingGroup.Purchases,
    abilitySubject: 'VendorCredit',
    numberColumn: 'vendorCreditNumber',
    amountColumn: 'amount',
    inventoryType: 'VendorCredit',
    zeroColumns: ['amount', 'discount', 'adjustment'],
    lines: [itemEntries('VendorCredit')],
    dependants: (d) =>
      positive(d.refundedAmount) || positive(d.invoicedAmount)
        ? 'The vendor credit is refunded or applied to bills. Remove those first.'
        : null,
  },
  {
    type: 'RefundVendorCredit',
    route: 'vendor-credits/refunds',
    table: 'refundVendorCreditTransactions',
    glTypes: ['RefundVendorCredit'],
    dateColumn: 'date',
    postedColumn: null,
    lockGroup: TransactionsLockingGroup.Purchases,
    abilitySubject: 'VendorCredit',
    numberColumn: 'referenceNo',
    amountColumn: 'amount',
    zeroColumns: ['amount'],
    lines: [],
    unapplyParent: {
      parentKey: 'vendorCreditId',
      amountColumn: 'amount',
      targetTable: 'vendorCredits',
      targetColumn: 'refundedAmount',
    },
  },
  {
    type: 'Expense',
    route: 'expenses',
    table: 'expensesTransactions',
    glTypes: ['Expense'],
    dateColumn: 'paymentDate',
    postedColumn: 'publishedAt',
    lockGroup: TransactionsLockingGroup.Financial,
    abilitySubject: 'Expense',
    numberColumn: 'referenceNo',
    amountColumn: 'totalAmount',
    zeroColumns: ['totalAmount'],
    lines: [
      {
        table: 'expenseTransactionCategories',
        foreignKey: 'expenseId',
        zeroColumns: ['amount'],
      },
    ],
    dependants: (d) =>
      positive(d.allocatedCostAmount)
        ? 'The expense has landed costs allocated. Remove them first.'
        : positive(d.invoicedAmount)
          ? 'The expense has been billed to a customer.'
          : null,
  },
  {
    type: 'Journal',
    route: 'manual-journals',
    table: 'manualJournals',
    glTypes: ['Journal'],
    dateColumn: 'date',
    postedColumn: 'publishedAt',
    lockGroup: TransactionsLockingGroup.Financial,
    abilitySubject: 'ManualJournal',
    numberColumn: 'journalNumber',
    amountColumn: 'amount',
    zeroColumns: ['amount'],
    lines: [
      {
        table: 'manualJournalsEntries',
        foreignKey: 'manualJournalId',
        zeroColumns: ['credit', 'debit'],
      },
    ],
  },
  {
    type: 'CashflowTransaction',
    route: 'banking/transactions',
    table: 'cashflowTransactions',
    glTypes: ['CashflowTransaction'],
    dateColumn: 'date',
    postedColumn: 'publishedAt',
    lockGroup: TransactionsLockingGroup.Financial,
    abilitySubject: 'Cashflow',
    numberColumn: 'transactionNumber',
    amountColumn: 'amount',
    zeroColumns: ['amount'],
    lines: [
      {
        table: 'cashflowTransactionLines',
        foreignKey: 'cashflowTransactionId',
        zeroColumns: ['amount'],
      },
    ],
    dependants: (d) =>
      d.uncategorizedTransactionId
        ? 'The transaction was created from a bank-feed line. Uncategorize it instead.'
        : null,
  },
  {
    type: 'InventoryAdjustment',
    route: 'inventory-adjustments',
    table: 'inventoryAdjustments',
    glTypes: ['InventoryAdjustment'],
    dateColumn: 'date',
    postedColumn: 'publishedAt',
    lockGroup: TransactionsLockingGroup.Financial,
    abilitySubject: 'InventoryAdjustment',
    numberColumn: 'referenceNo',
    inventoryType: 'InventoryAdjustment',
    zeroColumns: [],
    lines: [
      {
        table: 'inventoryAdjustmentsEntries',
        foreignKey: 'adjustmentId',
        zeroColumns: ['quantity', 'cost', 'value'],
      },
    ],
  },
];

export const VOID_DOCUMENTS_BY_TYPE = new Map(
  VOID_DOCUMENTS.map((d) => [d.type, d]),
);

export const VOID_DOCUMENTS_BY_ROUTE = new Map(
  VOID_DOCUMENTS.map((d) => [d.route, d]),
);

/** Whether the stored document row is posted (affects the ledger). */
export const isDocumentPosted = (
  descriptor: VoidDocumentDescriptor,
  doc: Record<string, any>,
): boolean =>
  descriptor.postedColumn === null ? true : !!doc[descriptor.postedColumn];

/** Routes not treated as writes to the document itself. */
const NON_MUTATING_SUFFIXES = new Set([
  'mail',
  'notify-by-sms',
  'generate-link',
  'void',
]);

type DeleteRouteKind = 'delete' | 'bulk-delete' | 'validate-bulk-delete';
export type DocumentRouteKind = DeleteRouteKind | 'mutate';

export interface DocumentRouteMatch {
  descriptor: VoidDocumentDescriptor;
  kind: DocumentRouteKind;
  /** Name of the route parameter carrying the document id (for delete/mutate). */
  paramName?: string;
}

// Longest routes first so `credit-notes/refunds` wins over `credit-notes`.
const ROUTES_LONGEST_FIRST = [...VOID_DOCUMENTS].sort(
  (a, b) => b.route.length - a.route.length,
);

/**
 * Maps an Express route pattern (e.g. `/api/sale-invoices/:id`) and method to the
 * document guard rule that applies, or null when the route is not a document write.
 */
export function matchDocumentRoute(
  method: string,
  routePath: string,
): DocumentRouteMatch | null {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return null;
  const path = routePath.replace(/^\/+/, '').replace(/^api\//, '');

  for (const descriptor of ROUTES_LONGEST_FIRST) {
    const { route } = descriptor;
    if (m === 'POST' && path === `${route}/bulk-delete`) {
      return { descriptor, kind: 'bulk-delete' };
    }
    if (m === 'POST' && path === `${route}/validate-bulk-delete`) {
      return { descriptor, kind: 'validate-bulk-delete' };
    }
    if (!path.startsWith(`${route}/:`)) continue;

    const [param, ...rest] = path.slice(route.length + 1).split('/');
    const paramName = param.slice(1);
    if (rest.length === 0 && m === 'DELETE') {
      return { descriptor, kind: 'delete', paramName };
    }
    if (rest.length > 0 && NON_MUTATING_SUFFIXES.has(rest[0])) return null;
    return { descriptor, kind: 'mutate', paramName };
  }
  return null;
}
