import knex, { Knex } from 'knex';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Bill } from '@/modules/Bills/models/Bill';
import { daysPastDue } from '@/modules/ob/Reports/openDocuments';
import {
  applyAsOfBalance,
  openDocumentsAsOfQuery,
  settlementsAfter,
  creditUsesAfter,
  splitByDueDate,
} from './openDocumentsAsOf';

const invoice = (attrs: Record<string, any> = {}) =>
  SaleInvoice.fromJson({
    id: 1,
    balance: 100,
    discount: 0,
    adjustment: 0,
    taxAmountWithheld: 0,
    paymentAmount: 0,
    creditedAmount: 0,
    writtenoffAmount: 0,
    exchangeRate: 1,
    invoiceDate: '2026-01-05',
    dueDate: '2026-01-20',
    ...attrs,
  } as any);

/** A knex stand-in: each table answers with its rows; the calls are kept. */
const fakeDb = (tables: Record<string, any[]>) => {
  const calls: Array<{ table: string; where: any[][] }> = [];
  const db: any = (name: string) => {
    const table = name.split(' ')[0];
    const call = { table, where: [] as any[][] };
    calls.push(call);
    const q: any = {
      then: (ok: any, no: any) =>
        Promise.resolve(tables[table] ?? []).then(ok, no),
    };
    ['join', 'whereIn', 'whereNull', 'select', 'sum', 'groupBy'].forEach(
      (m) => (q[m] = () => q),
    );
    q.where = (...args: any[]) => {
      call.where.push(args);
      return q;
    };
    return q;
  };
  return { db: db as Knex, calls };
};

describe('applyAsOfBalance', () => {
  const asOf = '2026-01-31';

  it('keeps the document when nothing was settled after the date', () => {
    const doc = invoice({ paymentAmount: 40 });
    applyAsOfBalance(doc, undefined, asOf);
    expect(doc.dueAmount).toBe(60);
  });

  it('adds back payments and credits dated after the date', () => {
    const doc = invoice({ paymentAmount: 70, creditedAmount: 30 });
    expect(doc.dueAmount).toBe(0);
    applyAsOfBalance(doc, { payments: 50_000n, credits: 30_000n }, asOf);
    expect(doc.dueAmount).toBe(80);
  });

  it('adds back in exact decimals', () => {
    const doc = invoice({ balance: 0.3, paymentAmount: 0.3 });
    applyAsOfBalance(doc, { payments: 200n, credits: 0n }, asOf);
    expect(doc.paymentAmount).toBe(0.1);
  });

  it('closes again what a later refund reopened', () => {
    const doc = invoice({ paymentAmount: 75 });
    applyAsOfBalance(doc, { payments: -25_000n, credits: 0n }, asOf);
    expect(doc.dueAmount).toBe(0);
  });

  it('counts a write-off from its own date only', () => {
    const writtenOff = (writtenoffAt: string) => {
      const doc = invoice({ writtenoffAmount: 100, writtenoffAt });
      applyAsOfBalance(doc, undefined, asOf);
      return doc.dueAmount;
    };
    expect(writtenOff('2026-01-31')).toBe(0);
    expect(writtenOff('2026-02-01')).toBe(100);
  });

  it('converts the as-of balance at the document rate', () => {
    const doc = invoice({ paymentAmount: 100, exchangeRate: 1.5 });
    applyAsOfBalance(doc, { payments: 100_000n, credits: 0n }, asOf);
    expect(doc.dueAmountLocal).toBe(150);
  });

  it('works on bills', () => {
    const bill = Bill.fromJson({
      amount: 100,
      discount: 0,
      adjustment: 0,
      paymentAmount: 60,
      creditedAmount: 40,
      exchangeRate: 1,
    } as any);
    applyAsOfBalance(bill, { payments: 60_000n, credits: 40_000n }, asOf);
    expect(bill.dueAmount).toBe(100);
  });
});

describe('settlementsAfter', () => {
  it('nets every invoice settlement source', async () => {
    const { db, calls } = fakeDb({
      payment_receives_entries: [{ docId: 1, amount: '50.100' }],
      ob_customer_deposit_allocations: [{ docId: 1, amount: '20.000' }],
      ob_payment_refunds: [{ docId: 1, amount: '5.000' }],
      credit_note_applied_invoice: [{ docId: 2, amount: '30.000' }],
    });
    const map = await settlementsAfter(db, 'invoice', '2026-01-31');
    expect(map.get(1)).toEqual({ payments: 65_100n, credits: 0n });
    expect(map.get(2)).toEqual({ payments: 0n, credits: 30_000n });
    // Strictly after the as-of date.
    calls.forEach((c) =>
      expect(c.where).toContainEqual([expect.any(String), '>', '2026-01-31']),
    );
  });

  it('reads bill payments and vendor credits for bills', async () => {
    const { db, calls } = fakeDb({
      bills_payments_entries: [{ docId: 7, amount: 10 }],
      vendor_credit_applied_bill: [{ docId: 7, amount: 4 }],
    });
    const map = await settlementsAfter(db, 'bill', '2026-01-31');
    expect(map.get(7)).toEqual({ payments: 10_000n, credits: 4_000n });
    expect(calls).toHaveLength(2);
  });
});

describe('settlementsAfter limited to contacts', () => {
  it('gives the same result for the contact and adds a contact filter to every source', async () => {
    const tables = {
      payment_receives_entries: [{ docId: 1, amount: '50.100' }],
      ob_customer_deposit_allocations: [{ docId: 1, amount: '20.000' }],
      ob_payment_refunds: [{ docId: 1, amount: '5.000' }],
      credit_note_applied_invoice: [{ docId: 1, amount: '30.000' }],
    };
    const all = fakeDb(tables);
    const limited = fakeDb(tables);
    const full = await settlementsAfter(all.db, 'invoice', '2026-01-31');
    const some = await settlementsAfter(limited.db, 'invoice', '2026-01-31', [
      9,
    ]);
    expect(some).toEqual(full);
    // One extra sub-query per source reads the customer's invoice ids.
    expect(
      limited.calls.filter((c) => c.table === 'sales_invoices'),
    ).toHaveLength(4);
    expect(all.calls.filter((c) => c.table === 'sales_invoices')).toHaveLength(
      0,
    );
  });

  it('filters bills by vendor', async () => {
    const { db, calls } = fakeDb({
      bills_payments_entries: [{ docId: 7, amount: 10 }],
    });
    const map = await settlementsAfter(db, 'bill', '2026-01-31', [3]);
    expect(map.get(7)).toEqual({ payments: 10_000n, credits: 0n });
    expect(calls.filter((c) => c.table === 'bills')).toHaveLength(2);
  });
});

describe('creditUsesAfter', () => {
  it('adds up applications to later invoices and later refunds', async () => {
    const { db } = fakeDb({
      credit_note_applied_invoice: [{ docId: 3, amount: '10.000' }],
      refund_credit_note_transactions: [{ docId: 3, amount: '2.500' }],
      payment_receives_entries: [{ docId: 4, amount: '8.000' }],
    });
    const notes = await creditUsesAfter(db, 'credit_note', [3], '2026-01-31');
    expect(notes.get(3)).toBe(12_500n);
    const pays = await creditUsesAfter(db, 'payment', [4], '2026-01-31');
    expect(pays.get(4)).toBe(8_000n);
  });

  it('runs no query without ids', async () => {
    const { db, calls } = fakeDb({});
    await creditUsesAfter(db, 'payment', [], '2026-01-31');
    expect(calls).toHaveLength(0);
  });
});

describe('openDocumentsAsOfQuery', () => {
  let db: Knex;
  beforeAll(() => {
    db = knex({ client: 'mysql2' });
  });
  afterAll(() => db.destroy());

  const sqlOf = (kind: 'invoice' | 'bill', ids: number[]) =>
    openDocumentsAsOfQuery(
      kind === 'invoice' ? SaleInvoice.query(db) : Bill.query(db),
      kind,
      '2026-01-31',
      ids,
    )
      .toKnexQuery()
      .toString();

  it('reads posted documents dated on or before the date, open now or settled later', () => {
    const sql = sqlOf('invoice', [5]);
    expect(sql).toMatch(/delivered_?at` is not null/i);
    expect(sql).toMatch(/invoice_?date` <= '2026-01-31'/i);
    expect(sql).toMatch(/writtenoff_?at` > '2026-01-31'/i);
    expect(sql).toMatch(/or `id` in \(5\)/);
    // Due on the full total: tax, discount and adjustment included.
    expect(sql).toContain('TAX_AMOUNT_WITHHELD');
  });

  it('reads bills the same way', () => {
    const sql = sqlOf('bill', [5]);
    expect(sql).toMatch(/opened_?at` is not null/i);
    expect(sql).toMatch(/bill_?date` <= '2026-01-31'/i);
    expect(sql).not.toMatch(/writtenoff/i);
  });
});

describe('splitByDueDate', () => {
  it('splits on the as-of date, not today', () => {
    const { current, overdue } = splitByDueDate(
      [
        invoice({ id: 1, dueDate: '2026-01-30' }),
        invoice({ id: 2, dueDate: '2026-01-31' }),
        invoice({ id: 3, dueDate: '2026-02-01' }),
        invoice({ id: 4, dueDate: null }),
      ],
      '2026-01-31',
    );
    expect(overdue.map((d) => d.id)).toEqual([1]);
    expect(current.map((d) => d.id)).toEqual([2, 3, 4]);
    expect(daysPastDue('2026-01-30', '2026-01-31')).toBe(1);
  });
});
