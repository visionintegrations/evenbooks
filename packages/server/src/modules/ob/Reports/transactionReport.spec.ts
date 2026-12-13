import { toMilli } from './money';
import { AccountInfo, LedgerRow, ReportRow } from './report.types';
import {
  SPLIT_LABEL,
  TransactionLine,
  buildTransactionReport,
  splitLabel,
  summariseTransaction,
  txnKey,
} from './transactionReport';

const ACCOUNTS = new Map<number, AccountInfo>(
  [
    {
      id: 1,
      name: 'Accounts Receivable (A/R)',
      accountType: 'accounts-receivable',
      normal: 'debit',
      code: '1100',
    },
    {
      id: 2,
      name: 'Sales',
      accountType: 'income',
      normal: 'credit',
      code: '4000',
    },
    {
      id: 3,
      name: 'Services',
      accountType: 'income',
      normal: 'credit',
      code: '4100',
    },
    {
      id: 4,
      name: 'Checking',
      accountType: 'bank',
      normal: 'debit',
      code: '1000',
    },
    {
      id: 5,
      name: 'Rent',
      accountType: 'expense',
      normal: 'debit',
      code: '6000',
    },
  ].map((a) => [a.id, { ...a, parentAccountId: null }]),
);

const L = (
  id: number,
  accountId: number,
  debit: string,
  credit: string,
): TransactionLine => ({
  id,
  accountId,
  debit: toMilli(debit),
  credit: toMilli(credit),
});

// Invoice 7: A/R 500 = Sales 300 + Services 200. Expense 9: Rent 100 / Checking 100.
const INVOICE = [L(1, 1, '500', '0'), L(2, 2, '0', '300'), L(3, 3, '0', '200')];
const EXPENSE = [L(4, 5, '100', '0'), L(5, 4, '0', '100')];
const LINES = new Map([
  [txnKey('SaleInvoice', 7), INVOICE],
  [txnKey('Expense', 9), EXPENSE],
]);

const row = (
  line: TransactionLine,
  referenceType: string,
  referenceId: number,
  date: string,
  contact?: [number, string],
): LedgerRow => ({
  id: line.id,
  date,
  accountId: line.accountId,
  referenceType,
  referenceId,
  transactionNumber: referenceType === 'SaleInvoice' ? 'INV-7' : null,
  referenceNumber: referenceType === 'Expense' ? 'EXP-9' : null,
  note: null,
  debit: line.debit,
  credit: line.credit,
  contactId: contact?.[0] ?? null,
  contactName: contact?.[1] ?? null,
  contactKind: contact ? 'customer' : null,
});

const ALL_ROWS = [
  ...INVOICE.map((l) =>
    row(l, 'SaleInvoice', 7, '2026-12-02', [10, 'Smith Wedding']),
  ),
  ...EXPENSE.map((l) => row(l, 'Expense', 9, '2026-12-01')),
];

const find = (rows: ReportRow[], id: string): ReportRow | undefined => {
  for (const r of rows) {
    if (r.id === id) return r;
    const hit = find(r.children ?? [], id);
    if (hit) return hit;
  }
  return undefined;
};

describe('C3 transaction detail report', () => {
  it('labels the split side', () => {
    expect(splitLabel(INVOICE[0], INVOICE, ACCOUNTS)).toBe(SPLIT_LABEL);
    expect(splitLabel(INVOICE[1], INVOICE, ACCOUNTS)).toBe(
      'Accounts Receivable (A/R)',
    );
    expect(splitLabel(EXPENSE[0], EXPENSE, ACCOUNTS)).toBe('Checking');
  });

  it('summarises a transaction by the line that carries the whole amount', () => {
    expect(summariseTransaction(INVOICE, ACCOUNTS)).toEqual({
      amount: 500000n,
      account: 'Accounts Receivable (A/R)',
      split: SPLIT_LABEL,
    });
    expect(summariseTransaction(EXPENSE, ACCOUNTS)).toMatchObject({
      account: 'Rent',
      split: 'Checking',
    });
  });

  it('groups by account with normal-signed amounts, running balance and totals', () => {
    const income = ALL_ROWS.filter(
      (r) => r.accountId === 2 || r.accountId === 3,
    );
    const res = buildTransactionReport({
      rows: income,
      accounts: ACCOUNTS,
      transactionLines: LINES,
      groupBy: 'account',
      layout: 'lines',
    });
    expect(res.rows.map((r) => r.id)).toEqual([
      'account_2',
      'account_3',
      'grand_total',
    ]);
    const line = find(res.rows, 'line_2')!;
    expect(line.cells).toMatchObject({
      date: '2026-12-02',
      transaction_type: 'Invoice',
      num: 'INV-7',
      name: 'Smith Wedding',
      account: 'Sales',
      split: 'Accounts Receivable (A/R)',
      amount: 300,
      balance: 300,
    });
    expect(line.link).toEqual({ referenceType: 'SaleInvoice', referenceId: 7 });
    expect(find(res.rows, 'account_2_total')!.cells.amount).toBe(300);
    expect(find(res.rows, 'grand_total')!.cells.amount).toBe(500);
  });

  it('adds beginning balances so the account total is the closing balance', () => {
    const res = buildTransactionReport({
      rows: ALL_ROWS.filter((r) => r.accountId === 4),
      accounts: ACCOUNTS,
      transactionLines: LINES,
      groupBy: 'account',
      layout: 'lines',
      openings: new Map([
        [4, toMilli('1000')],
        [1, toMilli('25')],
      ]),
    });
    expect(find(res.rows, 'account_4_opening')!.cells.balance).toBe(1000);
    expect(find(res.rows, 'line_5')!.cells.balance).toBe(900);
    expect(find(res.rows, 'account_4_total')!.cells.amount).toBe(900);
    // An account with only a beginning balance still shows.
    expect(find(res.rows, 'account_1_total')!.cells.amount).toBe(25);
  });

  it('flat list sorts by date', () => {
    const res = buildTransactionReport({
      rows: ALL_ROWS,
      accounts: ACCOUNTS,
      transactionLines: LINES,
      groupBy: 'none',
      layout: 'lines',
    });
    expect(res.rows[0].cells.date).toBe('2026-12-01');
  });

  it('transaction list: one row per transaction, grouped by contact', () => {
    const res = buildTransactionReport({
      rows: ALL_ROWS,
      accounts: ACCOUNTS,
      transactionLines: LINES,
      groupBy: 'contact',
      layout: 'transactions',
    });
    expect(res.rows.map((r) => r.id)).toEqual([
      'contact_10',
      'not_specified',
      'grand_total',
    ]);
    expect(find(res.rows, 'txn_SaleInvoice_7')!.cells).toMatchObject({
      amount: 500,
      account: 'Accounts Receivable (A/R)',
    });
    expect(find(res.rows, 'txn_Expense_9')!.cells).toMatchObject({
      amount: 100,
      num: 'EXP-9',
      transaction_type: 'Expense',
    });
    expect(find(res.rows, 'grand_total')!.cells.amount).toBe(600);
    expect(res.columns.map((c) => c.key)).not.toContain('balance');
  });

  it('truncates very long reports', () => {
    const res = buildTransactionReport({
      rows: ALL_ROWS,
      accounts: ACCOUNTS,
      transactionLines: LINES,
      groupBy: 'none',
      layout: 'lines',
      maxRows: 2,
    });
    expect(res.truncated).toBe(true);
  });
});
