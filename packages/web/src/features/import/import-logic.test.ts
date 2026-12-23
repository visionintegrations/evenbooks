import { describe, expect, it } from 'vitest';
import { canWith } from '@/lib/permissions';
import {
  abilityReason,
  canCommit,
  csvCell,
  IMPORT_STEPS,
  importAbilities,
  invalidatedKeys,
  issuesCsv,
  missingColumns,
  nextStep,
  rowIssues,
  stepFor,
  summarise,
  MORE_LIST_STEPS,
  TRANSACTION_STEPS,
  uploadProblems,
  validateSource,
} from './import-logic';
import type { QboPlan } from './types';

const role = (...pairs: string[]) =>
  canWith(
    pairs.map((p) => {
      const [subject = '', action = ''] = p.split(':');
      return { subject, action };
    }),
  );

const plan = (over: Partial<QboPlan> = {}): QboPlan => ({
  resource: 'customers',
  source: 'qbo-csv',
  totalRows: 4,
  validRows: 3,
  errorRows: 1,
  columns: { name: 'Customer', email: 'Email' },
  rows: [
    { row: 2, key: 'Acme', action: 'create', entityId: null, errors: [], warnings: [], data: {} },
    {
      row: 3,
      key: 'Bolt',
      action: 'update',
      entityId: 4,
      errors: [],
      warnings: ['Terms "Net 45" will be created.'],
      data: {},
    },
    { row: 4, key: 'Cog', action: 'match', entityId: 5, errors: [], warnings: [], data: {} },
    {
      row: 5,
      key: '=cmd',
      action: null,
      entityId: null,
      errors: [{ code: 'EMAIL_INVALID', message: '"x" is not an email address.', field: 'email' }],
      warnings: [],
      data: null,
    },
  ],
  ...over,
});

describe('import steps', () => {
  it('lists the six data types in import order', () => {
    expect(IMPORT_STEPS.map((s) => s.resource)).toEqual([
      'accounts',
      'customers',
      'vendors',
      'items',
      'invoices',
      'bills',
    ]);
    expect(IMPORT_STEPS.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(IMPORT_STEPS.filter((s) => s.conversionDateRequired).map((s) => s.resource)).toEqual([
      'invoices',
      'bills',
    ]);
  });

  it('points to the next step, then to opening balances', () => {
    expect(nextStep('accounts')).toMatchObject({ label: 'Customers', to: '/migration/customers' });
    expect(nextStep('bills')).toEqual({ label: 'Opening balances', to: '/migration/opening-balances' });
  });
});

describe('importAbilities', () => {
  it('needs View + Create to check and also Edit to import', () => {
    const a = importAbilities(
      role(
        'Customer:View',
        'Vendor:View',
        'Vendor:Create',
        'Vendor:Edit',
        'Item:Create',
        'Account:View',
        'Account:Create',
      ),
    );
    // A view-only role can't even check a file: the engine refuses its dry run.
    expect(a.customers).toEqual({ check: false, commit: false });
    expect(a.accounts).toEqual({ check: true, commit: false });
    expect(a.vendors).toEqual({ check: true, commit: true });
    expect(a.items).toEqual({ check: false, commit: false });
    expect(a.openingBalances).toBe(false);
  });

  it('also needs ManualJournal Create + Edit for invoices and bills', () => {
    const own = [
      'SaleInvoice:View',
      'SaleInvoice:Create',
      'SaleInvoice:Edit',
      'Bill:View',
      'Bill:Create',
      'Bill:Edit',
    ];
    expect(importAbilities(role(...own)).invoices).toEqual({ check: true, commit: false });
    expect(importAbilities(role(...own, 'ManualJournal:Create')).bills.commit).toBe(false);
    const full = importAbilities(role(...own, 'ManualJournal:Create', 'ManualJournal:Edit'));
    expect(full.invoices.commit && full.bills.commit && full.openingBalances).toBe(true);
  });

  it('is all false while the role loads and all true when it cannot be read', () => {
    const loading = importAbilities(canWith(undefined));
    expect(Object.values(loading).some((v) => (typeof v === 'boolean' ? v : v.check || v.commit))).toBe(
      false,
    );
    const unreadable = importAbilities(canWith(null));
    expect(unreadable.bills).toEqual({ check: true, commit: true });
    expect(unreadable.openingBalances).toBe(true);
  });

  it('explains disabled cards and hidden import buttons', () => {
    const customers = stepFor('customers');
    expect(abilityReason(customers, { check: false, commit: false }, 'check')).toBe(
      "Your role can't add customers, so you can't import them.",
    );
    expect(abilityReason(customers, { check: true, commit: false }, 'check')).toBeNull();
    expect(abilityReason(customers, { check: true, commit: false }, 'commit')).toMatch(
      /can't edit customers/,
    );
    expect(abilityReason(stepFor('bills'), { check: true, commit: false }, 'commit')).toMatch(
      /journal entries/,
    );
    expect(abilityReason(customers, { check: true, commit: true }, 'commit')).toBeNull();
  });
});

describe('plan summary and import gate', () => {
  it('counts rows, issues and actions on ready rows', () => {
    expect(summarise(plan())).toEqual({
      found: 4,
      ready: 3,
      errors: 1,
      warnings: 1,
      create: 1,
      update: 1,
      match: 1,
    });
  });

  it('blocks import on errors unless they are skipped', () => {
    expect(canCommit(plan(), false)).toBe(false);
    expect(canCommit(plan(), true)).toBe(true);
    expect(canCommit(plan({ errorRows: 0 }), false)).toBe(true);
    expect(canCommit(plan({ validRows: 0, errorRows: 4 }), true)).toBe(false);
  });

  it('blocks import when a required column is missing', () => {
    const p = plan({ columns: { email: 'Email' }, errorRows: 0 });
    expect(missingColumns(p).map((f) => f.field)).toEqual(['name']);
    expect(canCommit(p, true)).toBe(false);
  });

  it('accepts a grouped open-items report with no customer column (it comes from group rows)', () => {
    const p = plan({
      resource: 'invoices',
      errorRows: 0,
      columns: { date: 'Date', openBalance: 'Open balance' },
    });
    expect(missingColumns(p)).toEqual([]);
    expect(canCommit(p, false)).toBe(true);
  });

  it('words row issues with our column labels', () => {
    expect(rowIssues(plan().rows[3]!, stepFor('customers'))).toEqual([
      { kind: 'error', text: "Email: Email isn't valid" },
    ]);
    expect(rowIssues(plan().rows[1]!)).toEqual([
      { kind: 'warning', text: 'Terms "Net 45" will be created.' },
    ]);
  });
});

describe('issues CSV', () => {
  it('escapes quotes, commas and formula starts', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(null)).toBe('');
    expect(csvCell(12)).toBe('12');
  });

  it('lists one line per error and warning', () => {
    const csv = issuesCsv(plan());
    expect(csv.split('\r\n')).toEqual([
      'Row,Key,Severity,Code,Column,Issue',
      '3,Bolt,Warning,,,"Terms ""Net 45"" will be created."',
      "5,'=cmd,Error,EMAIL_INVALID,Email,Email isn't valid",
      '',
    ]);
  });
});

describe('upload checks', () => {
  it('applies the engine source rule', () => {
    for (const ok of ['', 'qbo', 'qbo-csv', ' QBO-2025.v1 ']) expect(validateSource(ok)).toBeNull();
    for (const bad of ['acme', 'qboe', 'qbo-', `qbo-${'x'.repeat(97)}`, 'qbo csv']) {
      expect(validateSource(bad)).toMatch(/must be "qbo"/);
    }
  });

  it('requires a file, the size cap and a conversion date for open items', () => {
    const big = new File(['x'], 'a.csv');
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    expect(uploadProblems(stepFor('customers'), { file: null, conversionDate: '', source: '' })).toEqual([
      'Choose a file to upload.',
    ]);
    expect(uploadProblems(stepFor('customers'), { file: big, conversionDate: '', source: '' })[0]).toMatch(
      /10 MB/,
    );
    expect(
      uploadProblems(stepFor('invoices'), {
        file: new File(['x'], 'a.xlsx'),
        conversionDate: '',
        source: '',
      }),
    ).toEqual(['Enter the conversion date: open items are dated on or before it.']);
    expect(
      uploadProblems(stepFor('bills'), {
        file: new File(['x'], 'a.txt'),
        conversionDate: '2025-12-31',
        source: 'x',
      }),
    ).toHaveLength(2);
  });
});

describe('transaction steps (G38)', () => {
  it('lists the transaction types with their engine subjects, no conversion date', () => {
    expect(TRANSACTION_STEPS.map((s) => [s.resource, s.subject, s.order])).toEqual([
      ['journal-entries', 'ManualJournal', 1],
      ['expenses', 'Expense', 2],
      ['estimates', 'SaleEstimate', 3],
      ['sales-receipts', 'SaleReceipt', 4],
      ['credit-memos', 'CreditNote', 5],
      ['payments-received', 'PaymentReceive', 6],
      ['bill-payments', 'PaymentMade', 7],
      ['vendor-credits', 'VendorCredit', 8],
    ]);
    expect(
      TRANSACTION_STEPS.every((s) => s.transactions && !s.conversionDateRequired && !s.needsJournal),
    ).toBe(true);
    expect(
      stepFor('sales-receipts')
        .fields.filter((f) => f.required)
        .map((f) => f.field),
    ).toEqual(['num', 'customer', 'date', 'depositAccount', 'item']);
  });

  it("needs the type's own View, Create and Edit", () => {
    const a = importAbilities(
      role(
        'Expense:View',
        'Expense:Create',
        'ManualJournal:View',
        'ManualJournal:Create',
        'ManualJournal:Edit',
      ),
    );
    expect(a['journal-entries']).toEqual({ check: true, commit: true });
    expect(a.expenses).toEqual({ check: true, commit: false });
    expect(a['credit-memos']).toEqual({ check: false, commit: false });
  });

  it('chains the transaction steps and returns to the hub after the last', () => {
    expect(nextStep('journal-entries')).toMatchObject({ label: 'Expenses', to: '/migration/expenses' });
    expect(nextStep('credit-memos')).toMatchObject({ to: '/migration/payments-received' });
    expect(nextStep('vendor-credits')).toEqual({ label: 'Import data', to: '/migration' });
    expect(invalidatedKeys('journal-entries')).toContainEqual(['journals']);
    expect(invalidatedKeys('sales-receipts')).toContainEqual(['sales-forms']);
  });

  it('does not ask for a conversion date', () => {
    const file = new File(['x'], 'je.csv', { type: 'text/csv' });
    expect(uploadProblems(stepFor('journal-entries'), { file, conversionDate: '', source: '' })).toEqual([]);
  });
});

describe('G38 slice 3 steps', () => {
  const fields = (r: Parameters<typeof stepFor>[0]) => stepFor(r).fields.map((f) => [f.field, f.label]);

  it('reads totals on payments, applications on credits and the discount on sales documents', () => {
    expect(fields('payments-received')).toContainEqual(['total', 'Total amount']);
    expect(fields('bill-payments')).toContainEqual(['total', 'Total amount']);
    expect(fields('credit-memos')).toEqual(
      expect.arrayContaining([
        ['applyDoc', 'Apply to invoice'],
        ['applyAmount', 'Amount applied'],
        ['discount', 'Discount'],
      ]),
    );
    expect(fields('vendor-credits')).toEqual(
      expect.arrayContaining([
        ['applyDoc', 'Apply to bill'],
        ['discount', 'Discount (not imported)'],
      ]),
    );
    expect(fields('sales-receipts')).toContainEqual(['discount', 'Discount']);
  });

  it('previews the unapplied part of payments and the applied part of credits', () => {
    const labels = (r: Parameters<typeof stepFor>[0]) => stepFor(r).preview.map((p) => p.label);
    expect(labels('payments-received')).toContain('Unapplied');
    expect(labels('bill-payments')).toContain('Unapplied');
    expect(labels('credit-memos')).toContain('Applied');
    expect(labels('vendor-credits')).toContain('Applied');
    expect(labels('journal-entries')).not.toContain('Unapplied');
  });
});

describe('G38 slice 2 steps', () => {
  it('payments need an invoice or bill and the amount applied; vendor credits a vendor and a product', () => {
    const req = (r: Parameters<typeof stepFor>[0]) =>
      stepFor(r)
        .fields.filter((f) => f.required)
        .map((f) => f.field);
    // G38 slice 3: the invoice or bill is optional (an amount without one is unapplied).
    expect(req('payments-received')).toEqual(['date', 'customer', 'depositAccount', 'amount']);
    expect(req('bill-payments')).toEqual(['date', 'vendor', 'paymentAccount', 'amount']);
    expect(req('vendor-credits')).toEqual(['num', 'vendor', 'date', 'item']);
    expect(req('journal-entries')).toEqual(['date', 'account']);
  });

  it('lists categories and tax rates under their engine subjects, without a conversion date', () => {
    expect(MORE_LIST_STEPS.map((s) => [s.resource, s.subject])).toEqual([
      ['item-categories', 'Item'],
      ['tax-rates', 'TaxRate'],
    ]);
    expect(MORE_LIST_STEPS.every((s) => s.plainList && !s.conversionDateRequired)).toBe(true);
    const a = importAbilities(role('TaxRate:View', 'TaxRate:Create'));
    expect(a['tax-rates']).toEqual({ check: true, commit: false });
    expect(nextStep('item-categories')).toMatchObject({ to: '/migration/tax-rates' });
    expect(invalidatedKeys('payments-received')).toContainEqual(['invoices']);
    expect(invalidatedKeys('bill-payments')).toContainEqual(['bills']);
  });
});
