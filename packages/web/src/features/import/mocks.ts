/**
 * Sample-session import: canned check results per data type (invented names), so the screens can be explored
 * without an engine. The uploaded file is not read and nothing is saved.
 */
import type { ImportInput, QboCommitResult, QboPlan, QboPlanRow, QboResource } from './types';

const ok = (
  row: number,
  key: string,
  action: QboPlanRow['action'],
  data: Record<string, unknown>,
): QboPlanRow => ({
  row,
  key,
  action,
  entityId: action === 'create' ? null : row * 10,
  errors: [],
  warnings: [],
  data,
});

const SAMPLE_ROWS: Record<QboResource, { columns: Record<string, string>; rows: QboPlanRow[] }> = {
  accounts: {
    columns: { name: 'Full name', type: 'Type', detailType: 'Detail type', code: 'Account #' },
    rows: [
      ok(5, 'Harbor Savings Checking', 'create', {
        accountType: 'bank',
        detailType: 'Checking',
        code: '1010',
      }),
      ok(6, 'Undeposited Funds', 'match', {
        accountType: 'other-current-asset',
        detailType: 'Undeposited Funds',
      }),
      ok(7, 'Studio Rent', 'create', {
        accountType: 'expense',
        detailType: 'Rent or Lease of Buildings',
        code: '6100',
      }),
    ],
  },
  customers: {
    columns: {
      name: 'Customer full name',
      company: 'Company name',
      email: 'Email',
      phone: 'Phone numbers',
      terms: 'Terms',
    },
    rows: [
      ok(5, 'Maple Row Bakery', 'create', {
        companyName: 'Maple Row Bakery',
        email: 'orders@maplerow.example',
      }),
      {
        ...ok(6, 'Juniper Lane Florist', 'update', {
          companyName: 'Juniper Lane Florist',
          workPhone: '555-0142',
        }),
        warnings: ['Terms "Net 45" are not in Evenbooks yet and will be created.'],
      },
      ok(7, 'Cobalt Cycle Works', 'create', { email: 'hello@cobaltcycle.example' }),
      {
        row: 8,
        key: 'Pebble Creek Dental',
        action: null,
        entityId: null,
        errors: [{ code: 'EMAIL_INVALID', message: '"front desk" is not an email address.', field: 'email' }],
        warnings: [],
        data: { email: 'front desk' },
      },
    ],
  },
  vendors: {
    columns: { name: 'Vendor', email: 'Email', phone: 'Phone' },
    rows: [
      ok(5, 'Northgate Paper Supply', 'create', { email: 'ar@northgate.example' }),
      ok(6, 'Brightline Utilities', 'create', { workPhone: '555-0190' }),
    ],
  },
  items: {
    columns: {
      name: 'Product/Service name',
      type: 'Type',
      price: 'Sales price / rate',
      incomeAccount: 'Income account',
    },
    rows: [
      ok(2, 'Design consultation', 'create', { type: 'service', incomeAccount: 'Services' }),
      ok(3, 'Printed banner', 'create', {
        type: 'non-inventory',
        incomeAccount: 'Sales',
        expenseAccount: 'Supplies',
      }),
    ],
  },
  invoices: {
    columns: {
      date: 'Date',
      txnType: 'Transaction type',
      num: 'Num',
      customer: 'Customer',
      openBalance: 'Open balance',
    },
    rows: [
      ok(6, '1042', 'create', {
        contactName: 'Maple Row Bakery',
        date: '2025-11-20',
        dueDate: '2025-12-20',
        amountCents: 84000,
        openCents: 84000,
      }),
      ok(7, '1047', 'create', {
        contactName: 'Juniper Lane Florist',
        date: '2025-12-05',
        dueDate: '2026-01-04',
        amountCents: 125050,
        openCents: 60000,
      }),
    ],
  },
  bills: {
    columns: {
      date: 'Date',
      txnType: 'Transaction type',
      num: 'Num',
      vendor: 'Vendor',
      openBalance: 'Open balance',
    },
    rows: [
      ok(6, 'NP-311', 'create', {
        contactName: 'Northgate Paper Supply',
        date: '2025-12-01',
        dueDate: '2025-12-31',
        amountCents: 31275,
        openCents: 31275,
      }),
    ],
  },
  'journal-entries': {
    columns: { num: 'Journal no', date: 'Date', account: 'Account', debit: 'Debits', credit: 'Credits' },
    rows: [
      {
        ...ok(2, 'JE-101', 'create', { number: 'JE-101', date: '2025-01-15', lines: 2, totalCents: 12050 }),
        rows: [2, 3],
      },
    ],
  },
  expenses: {
    columns: {
      num: 'Ref no',
      date: 'Payment date',
      paymentAccount: 'Payment account',
      account: 'Category',
      amount: 'Amount',
    },
    rows: [
      {
        ...ok(2, 'EXP-12', 'create', {
          number: 'EXP-12',
          date: '2025-01-20',
          name: 'Northgate Paper Supply',
          lines: 2,
          totalCents: 7525,
        }),
        rows: [2, 3],
      },
    ],
  },
  estimates: {
    columns: {
      num: 'Estimate no',
      customer: 'Customer',
      date: 'Date',
      item: 'Product/Service',
      rate: 'Rate',
    },
    rows: [
      ok(2, '1001', 'create', {
        number: '1001',
        date: '2025-02-01',
        name: 'Maple Row Bakery',
        lines: 1,
        totalCents: 12000,
      }),
    ],
  },
  'sales-receipts': {
    columns: {
      num: 'Sales receipt no',
      customer: 'Customer',
      date: 'Date',
      depositAccount: 'Deposit to',
      item: 'Product/Service',
      amount: 'Amount',
    },
    rows: [
      ok(2, 'SR-7', 'create', {
        number: 'SR-7',
        date: '2025-02-02',
        name: 'Maple Row Bakery',
        lines: 1,
        totalCents: 8000,
      }),
    ],
  },
  'credit-memos': {
    columns: {
      num: 'Credit memo no',
      customer: 'Customer',
      date: 'Date',
      item: 'Product/Service',
      amount: 'Amount',
    },
    rows: [
      ok(2, 'CM-3', 'create', {
        number: 'CM-3',
        date: '2025-02-03',
        name: 'Juniper Lane Florist',
        lines: 1,
        totalCents: 1500,
      }),
    ],
  },
  'payments-received': {
    columns: {
      date: 'Date',
      customer: 'Customer',
      depositAccount: 'Deposit to',
      doc: 'Invoice no',
      amount: 'Amount',
    },
    rows: [
      {
        ...ok(2, 'PAY-21', 'create', {
          number: 'PAY-21',
          date: '2025-03-04',
          name: 'Maple Row Bakery',
          lines: 2,
          totalCents: 18000,
        }),
        rows: [2, 3],
      },
    ],
  },
  'bill-payments': {
    columns: {
      num: 'Check no',
      date: 'Date',
      vendor: 'Vendor',
      paymentAccount: 'Payment account',
      doc: 'Bill no',
      amount: 'Amount',
    },
    rows: [
      ok(2, '4410', 'create', {
        number: '4410',
        date: '2025-03-06',
        name: 'Northgate Paper Supply',
        lines: 1,
        totalCents: 6000,
      }),
    ],
  },
  'vendor-credits': {
    columns: {
      num: 'Vendor credit no',
      vendor: 'Vendor',
      date: 'Date',
      item: 'Product/Service',
      amount: 'Amount',
    },
    rows: [
      ok(2, 'VC-2', 'create', {
        number: 'VC-2',
        date: '2025-03-08',
        name: 'Northgate Paper Supply',
        lines: 1,
        totalCents: 1200,
      }),
    ],
  },
  'item-categories': {
    columns: { name: 'Category', description: 'Description' },
    rows: [ok(2, 'Baked goods', 'create', { name: 'Baked goods', description: 'Breads and pastries' })],
  },
  'tax-rates': {
    columns: { name: 'Tax rate name', code: 'Code', rate: 'Rate' },
    rows: [ok(2, 'CITY', 'create', { name: 'City tax', code: 'CITY', rate: 2.5 })],
  },
};

const pause = () => new Promise((r) => setTimeout(r, 150));

export function samplePlan(resource: QboResource): QboPlan {
  const { columns, rows } = SAMPLE_ROWS[resource];
  const errorRows = rows.filter((r) => r.errors.length).length;
  return {
    resource,
    source: 'qbo-csv',
    totalRows: rows.length,
    validRows: rows.length - errorRows,
    errorRows,
    columns: { ...columns },
    rows: rows.map((r) => ({ ...r })),
  };
}

export const mockImport = {
  async dryRun(resource: QboResource, input: ImportInput): Promise<QboPlan> {
    void input;
    await pause();
    return samplePlan(resource);
  },

  async commit(resource: QboResource, input: ImportInput): Promise<QboCommitResult> {
    await pause();
    const plan = samplePlan(resource);
    const valid = plan.rows.filter((r) => !r.errors.length);
    const count = (a: QboPlanRow['action']) => valid.filter((r) => r.action === a).length;
    return {
      resource,
      source: plan.source,
      totalRows: plan.totalRows,
      skipped: input.skipInvalid ? plan.errorRows : 0,
      created: count('create'),
      updated: count('update'),
      matched: count('match'),
      failed: 0,
      rows: valid.map((r) => ({ row: r.row, key: r.key, action: r.action, id: r.entityId ?? r.row })),
    };
  },
};
