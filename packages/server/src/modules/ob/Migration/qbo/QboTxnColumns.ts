import { QboColumnSpec } from './QboColumns';

/**
 * Evenbooks M8 G38: transaction types imported from a file, one row per line.
 * See docs/evenbooks/design/m8-g38-import.md.
 */
export const TXN_RESOURCES = [
  'journal-entries',
  'expenses',
  'estimates',
  'sales-receipts',
  'credit-memos',
  // Evenbooks G38 slice 2.
  'payments-received',
  'bill-payments',
  'vendor-credits',
] as const;

export type TxnResource = (typeof TXN_RESOURCES)[number];

export const isTxnResource = (value: unknown): value is TxnResource =>
  (TXN_RESOURCES as readonly unknown[]).includes(value);

export type SalesTxnResource =
  | 'estimates'
  | 'sales-receipts'
  | 'credit-memos'
  | 'vendor-credits';

/** Item-line documents (vendor credits have item lines like the sales documents). */
export const isSalesTxn = (r: TxnResource): r is SalesTxnResource =>
  r === 'estimates' ||
  r === 'sales-receipts' ||
  r === 'credit-memos' ||
  r === 'vendor-credits';

export type PaymentTxnResource = 'payments-received' | 'bill-payments';

export const isPaymentTxn = (r: TxnResource): r is PaymentTxnResource =>
  r === 'payments-received' || r === 'bill-payments';

/** Fields read from a transaction's first row; later rows may repeat them but not change them. */
export const TXN_HEADER_FIELDS: Record<TxnResource, string[]> = {
  // Slice 4: `currency` on every type but expenses (foreign rows are refused or, on payments, converted).
  'journal-entries': ['date', 'memo', 'txnType', 'currency'],
  expenses: ['date', 'paymentAccount', 'payee', 'memo'],
  // Slice 3: the discount is a transaction field on sales documents (lines may repeat it).
  estimates: [
    'date',
    'customer',
    'expirationDate',
    'memo',
    'discount',
    'currency',
  ],
  'sales-receipts': [
    'date',
    'customer',
    'depositAccount',
    'memo',
    'discount',
    'currency',
  ],
  'credit-memos': ['date', 'customer', 'memo', 'discount', 'currency'],
  'payments-received': [
    'date',
    'customer',
    'depositAccount',
    'refNo',
    'memo',
    'total',
    'currency',
    'exchangeRate',
  ],
  'bill-payments': [
    'date',
    'vendor',
    'paymentAccount',
    'memo',
    'total',
    'currency',
    'exchangeRate',
  ],
  // Slice 4: vendor credits take a transaction discount like credit memos.
  'vendor-credits': ['date', 'vendor', 'refNo', 'memo', 'discount', 'currency'],
};

/** Slice 4: the transaction currency, and a payment's exchange rate (home units per 1 foreign unit). */
const currencyField = { currency: ['Currency', 'Currency code'] };
const paymentFx = {
  ...currencyField,
  exchangeRate: ['Exchange rate', 'FX rate', 'Currency rate'],
  homeAmount: ['Home amount', 'Amount (home)', 'Home currency amount'],
};

/** Slice 2: tax, discount and class/location columns read per line (see the design note). */
const lineExtras = {
  class: ['Class', 'Class name'],
  location: ['Location', 'Location name', 'Department'],
};
const taxExtras = {
  taxRate: [
    'Tax code',
    'Tax rate',
    'Tax rate name',
    'Sales tax code',
    'Tax name',
  ],
  tax: ['Tax', 'Tax amount', 'Taxable', 'Sales tax', 'Sales tax amount'],
  discount: [
    'Discount',
    'Discount amount',
    'Discount %',
    'Discount percent',
    'Discount rate',
    'Discount value',
  ],
};

/** Slice 3: a credit's application to an invoice (credit memos) or bill (vendor credits). */
const applyAmount = ['Amount applied', 'Applied amount', 'Amount to apply'];
const creditMemoApply = {
  applyDoc: [
    'Apply to invoice',
    'Applied to invoice',
    'Invoice no',
    'Invoice number',
    'Applied to',
  ],
  applyAmount,
};
const vendorCreditApply = {
  applyDoc: [
    'Apply to bill',
    'Applied to bill',
    'Bill no',
    'Bill number',
    'Applied to',
  ],
  applyAmount,
};

const salesLine = {
  item: ['Product/Service', 'Product/Service name', 'Item', 'Item name'],
  description: ['Description', 'Item description', 'Line description'],
  qty: ['Qty', 'Quantity', 'Item quantity'],
  rate: ['Rate', 'Unit price', 'Sales price', 'Item rate'],
  amount: ['Amount', 'Line amount', 'Item amount'],
  ...taxExtras,
  ...lineExtras,
};

const salesSpec = (
  numberAliases: string[],
  dateAliases: string[],
  extra: Record<string, string[]> = {},
  extraRequired: string[] = [],
): QboColumnSpec => ({
  fields: {
    num: [...numberAliases, 'Num', 'No.', 'Number', 'Ref no'],
    customer: ['Customer', 'Customer name', 'Customer full name', 'Name'],
    date: [...dateAliases, 'Date'],
    memo: ['Memo', 'Message', 'Note', 'Message on statement'],
    ...extra,
    ...salesLine,
    ...currencyField,
  },
  required: ['num', 'customer', 'date', 'item', ...extraRequired],
  contentFields: ['item', 'description', 'customer', 'memo'],
});

export const TXN_COLUMNS: Record<TxnResource, QboColumnSpec> = {
  'journal-entries': {
    fields: {
      num: ['Journal no', 'Journal number', 'Journal no.', 'Num', 'No.'],
      date: ['Journal date', 'Date'],
      txnType: ['Transaction type', 'Type'],
      account: ['Account', 'Account name', 'Account full name'],
      debit: ['Debits', 'Debit'],
      credit: ['Credits', 'Credit'],
      description: ['Description', 'Line description', 'Memo/Description'],
      name: ['Name', 'Customer/Vendor'],
      memo: ['Memo', 'Journal memo'],
      ...lineExtras,
      ...currencyField,
    },
    // Slice 2: the number is optional (journals without one are grouped by date and balance).
    required: ['date', 'account'],
    contentFields: ['account', 'description', 'name', 'memo'],
  },
  expenses: {
    fields: {
      num: ['Ref no', 'Ref no.', 'Expense no', 'Reference no', 'Num', 'No.'],
      date: ['Payment date', 'Expense date', 'Date'],
      paymentAccount: [
        'Payment account',
        'Bank/Credit account',
        'Paid from',
        'Bank account',
      ],
      payee: ['Payee', 'Vendor', 'Name'],
      account: [
        'Expense account',
        'Category',
        'Account',
        'Expense line account',
      ],
      amount: ['Amount', 'Line amount', 'Expense line amount'],
      description: [
        'Description',
        'Line description',
        'Expense description',
        'Memo/Description',
      ],
      memo: ['Memo'],
      ...lineExtras,
    },
    required: ['date', 'paymentAccount', 'account', 'amount'],
    contentFields: [
      'account',
      'description',
      'payee',
      'paymentAccount',
      'memo',
    ],
  },
  estimates: salesSpec(['Estimate no', 'Estimate number'], ['Estimate date'], {
    expirationDate: ['Expiration date', 'Expiry date'],
  }),
  'sales-receipts': salesSpec(
    ['Sales receipt no', 'Receipt no', 'Sales receipt number'],
    ['Sales receipt date', 'Receipt date'],
    { depositAccount: ['Deposit to', 'Deposit account'] },
    ['depositAccount'],
  ),
  'credit-memos': salesSpec(
    ['Credit memo no', 'Credit memo number', 'Credit no'],
    ['Credit memo date'],
    creditMemoApply,
  ),
  'payments-received': {
    fields: {
      num: ['Payment no', 'Payment number', 'Payment no.', 'Num', 'No.'],
      date: ['Payment date', 'Date'],
      customer: ['Customer', 'Customer name', 'Received from', 'Name'],
      depositAccount: ['Deposit to', 'Deposit account'],
      refNo: ['Ref no', 'Ref no.', 'Reference no', 'Reference number'],
      memo: ['Memo'],
      doc: [
        'Invoice no',
        'Invoice number',
        'Invoice no.',
        'Applied to',
        'Invoice',
      ],
      amount: ['Amount', 'Amount applied', 'Applied amount', 'Payment amount'],
      total: [
        'Total amount',
        'Payment total',
        'Total payment',
        'Amount received',
      ],
      ...paymentFx,
    },
    // Slice 3: the invoice is optional; an amount without one is kept as customer credit.
    required: ['date', 'customer', 'depositAccount', 'amount'],
    contentFields: ['doc', 'customer', 'memo'],
  },
  'bill-payments': {
    fields: {
      num: [
        'Payment no',
        'Payment number',
        'Check no',
        'Check no.',
        'Ref no',
        'Ref no.',
        'Num',
        'No.',
      ],
      date: ['Payment date', 'Date'],
      vendor: ['Vendor', 'Vendor name', 'Payee', 'Name'],
      paymentAccount: [
        'Payment account',
        'Bank/Credit account',
        'Paid from',
        'Bank account',
      ],
      memo: ['Memo'],
      doc: ['Bill no', 'Bill number', 'Bill no.', 'Applied to', 'Bill'],
      amount: ['Amount', 'Amount applied', 'Applied amount', 'Payment amount'],
      total: ['Total amount', 'Payment total', 'Total payment', 'Amount paid'],
      ...paymentFx,
    },
    // Slice 3: the bill is optional; an amount without one is a prepayment to the vendor.
    required: ['date', 'vendor', 'paymentAccount', 'amount'],
    contentFields: ['doc', 'vendor', 'memo'],
  },
  'vendor-credits': {
    fields: {
      num: [
        'Vendor credit no',
        'Vendor credit number',
        'Credit no',
        'Num',
        'No.',
        'Number',
      ],
      vendor: ['Vendor', 'Vendor name', 'Payee', 'Name'],
      date: ['Vendor credit date', 'Credit date', 'Date'],
      refNo: ['Ref no', 'Ref no.', 'Reference no'],
      memo: ['Memo', 'Note'],
      ...salesLine,
      ...vendorCreditApply,
      ...currencyField,
    },
    required: ['num', 'vendor', 'date', 'item'],
    contentFields: ['item', 'description', 'vendor', 'memo'],
  },
};
