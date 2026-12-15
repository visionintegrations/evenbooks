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
] as const;

export type TxnResource = (typeof TXN_RESOURCES)[number];

export const isTxnResource = (value: unknown): value is TxnResource =>
  (TXN_RESOURCES as readonly unknown[]).includes(value);

export type SalesTxnResource = 'estimates' | 'sales-receipts' | 'credit-memos';

export const isSalesTxn = (r: TxnResource): r is SalesTxnResource =>
  r === 'estimates' || r === 'sales-receipts' || r === 'credit-memos';

/** Fields read from a transaction's first row; later rows may repeat them but not change them. */
export const TXN_HEADER_FIELDS: Record<TxnResource, string[]> = {
  'journal-entries': ['date', 'memo', 'txnType'],
  expenses: ['date', 'paymentAccount', 'payee', 'memo'],
  estimates: ['date', 'customer', 'expirationDate', 'memo'],
  'sales-receipts': ['date', 'customer', 'depositAccount', 'memo'],
  'credit-memos': ['date', 'customer', 'memo'],
};

const salesLine = {
  item: ['Product/Service', 'Product/Service name', 'Item', 'Item name'],
  description: ['Description', 'Item description', 'Line description'],
  qty: ['Qty', 'Quantity', 'Item quantity'],
  rate: ['Rate', 'Unit price', 'Sales price', 'Item rate'],
  amount: ['Amount', 'Line amount', 'Item amount'],
  tax: ['Tax', 'Tax amount', 'Taxable', 'Tax code'],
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
    },
    required: ['num', 'date', 'account'],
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
  ),
};
