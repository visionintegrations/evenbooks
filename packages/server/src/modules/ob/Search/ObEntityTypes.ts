import { AbilitySubject } from '@/modules/Roles/Roles.types';
import {
  creditNoteTotalSql,
  saleReceiptTotalSql,
} from '@/modules/ob/SalesTax/documentTax.utils';

/**
 * Evenbooks A6: the entity types that global search and the external-id map know about.
 * Identifiers are camelCase because the tenant knex maps them to UPPER_SNAKE.
 */
export const OB_ENTITY_TYPES = [
  'customer',
  'vendor',
  'item',
  'account',
  'invoice',
  'bill',
  'estimate',
  'receipt',
  'payment_received',
  'bill_payment',
  'expense',
  'credit_note',
  'manual_journal',
  'bank_deposit',
  // Evenbooks G38 slice 2: vendor credits imported from a file.
  'vendor_credit',
] as const;

export type ObEntityType = (typeof OB_ENTITY_TYPES)[number];

export type ObEntityKind = 'contact' | 'item' | 'account' | 'document';

export interface ObEntityDef {
  type: ObEntityType;
  kind: ObEntityKind;
  /** Display label, e.g. "Invoice". */
  label: string;
  /** CASL subject the engine checks for this type's routes. */
  subject: AbilitySubject;
  table: string;
  /** `contacts.contactService` filter for customers/vendors. */
  contactService?: 'customer' | 'vendor';
  numberCol?: string;
  referenceCol?: string;
  amountCol?: string;
  /**
   * Evenbooks P4a: a SQL expression used instead of `amountCol` when the document's amount
   * is computed, e.g. a total after discount, adjustment and tax. Takes the table alias with
   * its dot as the connection writes it (tenant connections upper-case identifiers, so `t`
   * becomes `` `T` ``, and MySQL aliases are case-sensitive on Linux).
   */
  amountSql?: (alias: string) => string;
  dateCol?: string;
  /** FK to `contacts` on documents. */
  contactCol?: string;
  /** Soft-delete column: rows with a value are treated as gone. */
  deletedCol?: string;
}

const doc = (
  type: ObEntityType,
  label: string,
  subject: AbilitySubject,
  table: string,
  cols: Pick<
    ObEntityDef,
    | 'numberCol'
    | 'referenceCol'
    | 'amountCol'
    | 'amountSql'
    | 'dateCol'
    | 'contactCol'
    | 'deletedCol'
  >,
): ObEntityDef => ({ type, kind: 'document', label, subject, table, ...cols });

export const OB_ENTITY_DEFS: Record<ObEntityType, ObEntityDef> = {
  customer: {
    type: 'customer',
    kind: 'contact',
    label: 'Customer',
    subject: AbilitySubject.Customer,
    table: 'contacts',
    contactService: 'customer',
    amountCol: 'balance',
  },
  vendor: {
    type: 'vendor',
    kind: 'contact',
    label: 'Vendor',
    subject: AbilitySubject.Vendor,
    table: 'contacts',
    contactService: 'vendor',
    amountCol: 'balance',
  },
  item: {
    type: 'item',
    kind: 'item',
    label: 'Product/service',
    subject: AbilitySubject.Item,
    table: 'items',
    amountCol: 'sellPrice',
  },
  account: {
    type: 'account',
    kind: 'account',
    label: 'Account',
    subject: AbilitySubject.Account,
    table: 'accounts',
  },
  invoice: doc(
    'invoice',
    'Invoice',
    AbilitySubject.SaleInvoice,
    'salesInvoices',
    {
      numberCol: 'invoiceNo',
      referenceCol: 'referenceNo',
      amountCol: 'balance',
      dateCol: 'invoiceDate',
      contactCol: 'customerId',
    },
  ),
  bill: doc('bill', 'Bill', AbilitySubject.Bill, 'bills', {
    numberCol: 'billNumber',
    referenceCol: 'referenceNo',
    amountCol: 'amount',
    dateCol: 'billDate',
    contactCol: 'vendorId',
  }),
  estimate: doc(
    'estimate',
    'Estimate',
    AbilitySubject.SaleEstimate,
    'salesEstimates',
    {
      numberCol: 'estimateNumber',
      referenceCol: 'reference',
      amountCol: 'amount',
      dateCol: 'estimateDate',
      contactCol: 'customerId',
    },
  ),
  receipt: doc(
    'receipt',
    'Sales receipt',
    AbilitySubject.SaleReceipt,
    'salesReceipts',
    {
      numberCol: 'receiptNumber',
      referenceCol: 'referenceNo',
      amountCol: 'amount',
      // P4a: what the receipt charged (subtotal - discount + adjustment + exclusive tax).
      amountSql: saleReceiptTotalSql,
      dateCol: 'receiptDate',
      contactCol: 'customerId',
    },
  ),
  payment_received: doc(
    'payment_received',
    'Payment',
    AbilitySubject.PaymentReceive,
    'paymentReceives',
    {
      numberCol: 'paymentReceiveNo',
      referenceCol: 'referenceNo',
      amountCol: 'amount',
      dateCol: 'paymentDate',
      contactCol: 'customerId',
    },
  ),
  bill_payment: doc(
    'bill_payment',
    'Bill payment',
    AbilitySubject.PaymentMade,
    'billsPayments',
    {
      numberCol: 'paymentNumber',
      referenceCol: 'reference',
      amountCol: 'amount',
      dateCol: 'paymentDate',
      contactCol: 'vendorId',
    },
  ),
  expense: doc(
    'expense',
    'Expense',
    AbilitySubject.Expense,
    'expensesTransactions',
    {
      referenceCol: 'referenceNo',
      amountCol: 'totalAmount',
      dateCol: 'paymentDate',
      contactCol: 'payeeId',
    },
  ),
  credit_note: doc(
    'credit_note',
    'Credit memo',
    AbilitySubject.CreditNote,
    'creditNotes',
    {
      numberCol: 'creditNoteNumber',
      referenceCol: 'referenceNo',
      amountCol: 'amount',
      // P4a: what the credit memo credited (the same total its remaining credit uses).
      amountSql: creditNoteTotalSql,
      dateCol: 'creditNoteDate',
      contactCol: 'customerId',
    },
  ),
  manual_journal: doc(
    'manual_journal',
    'Journal entry',
    AbilitySubject.ManualJournal,
    'manualJournals',
    {
      numberCol: 'journalNumber',
      referenceCol: 'reference',
      amountCol: 'amount',
      dateCol: 'date',
    },
  ),
  vendor_credit: doc(
    'vendor_credit',
    'Vendor credit',
    AbilitySubject.VendorCredit,
    'vendorCredits',
    {
      numberCol: 'vendorCreditNumber',
      referenceCol: 'referenceNo',
      amountCol: 'amount',
      dateCol: 'vendorCreditDate',
      contactCol: 'vendorId',
    },
  ),
  // Evenbooks A5 bank deposits (soft-deleted; voided deposits stay searchable).
  bank_deposit: doc(
    'bank_deposit',
    'Deposit',
    AbilitySubject.Cashflow,
    'obBankDeposits',
    {
      referenceCol: 'referenceNo',
      amountCol: 'total',
      dateCol: 'depositDate',
      deletedCol: 'deletedAt',
    },
  ),
};

export const isObEntityType = (value: unknown): value is ObEntityType =>
  typeof value === 'string' &&
  (OB_ENTITY_TYPES as readonly string[]).includes(value);
