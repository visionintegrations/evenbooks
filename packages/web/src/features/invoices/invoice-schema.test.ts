import { describe, expect, it } from 'vitest';
import type { Preferences } from '@/data/types';
import {
  defaultInvoice,
  defaultNewInvoice,
  fromInvoiceDetail,
  invoiceSchema,
  invoiceStatus,
  NO_LINES_MESSAGE,
  toInvoiceInput,
  withoutNoLinesError,
  lineCents,
  lineSubCent,
  newLine,
  subtotalFor,
  totalsFor,
  type InvoiceLine,
} from './invoice-schema';

const line = (p: Partial<InvoiceLine>): InvoiceLine => ({ ...newLine(), ...p });

describe('invoice form logic', () => {
  it('starts with two blank lines, Net 30 and a due date 30 days out', () => {
    const v = defaultInvoice('1043', new Date(2026, 11, 12));
    expect(v.lines).toHaveLength(2);
    expect(v.termId).toBe('net_30');
    expect(v.invoiceDate).toBe('2026-12-12');
    expect(v.dueDate).toBe('2027-01-11');
  });

  it('G39: a new invoice takes the next number and default message from Settings', () => {
    const prefs = {
      invoiceAutoNumber: true,
      invoicePrefix: 'INV-',
      invoiceNextNumber: '0042',
      invoiceMessage: 'Payment due on receipt.',
    } as Preferences;
    const v = defaultNewInvoice(prefs, new Date(2026, 11, 12), null);
    expect(v.invoiceNo).toBe('INV-0042');
    expect(v.messageOnInvoice).toBe('Payment due on receipt.');
    expect(v.termId).toBe('');
    expect(v.dueDate).toBe('2026-12-12');
  });

  it('G39: custom invoice numbers start blank but keep the default message', () => {
    const prefs = {
      invoiceAutoNumber: false,
      invoicePrefix: 'INV-',
      invoiceNextNumber: '0042',
      invoiceMessage: 'Payment due on receipt.',
    } as Preferences;
    const v = defaultNewInvoice(prefs);
    expect(v.invoiceNo).toBe('');
    expect(v.messageOnInvoice).toBe('Payment due on receipt.');
  });

  it('G39: without settings a new invoice is blank and the engine numbers it', () => {
    const v = defaultNewInvoice(undefined);
    expect(v.invoiceNo).toBe('');
    expect(v.messageOnInvoice).toBe('');
  });

  it('computes line amounts from QuickMath qty and rate', () => {
    expect(lineCents(line({ qty: '4*2', rate: '65' }))).toBe(52_000);
    expect(lineCents(line({ qty: '1', rate: '1.005' }))).toBe(101);
    expect(lineCents(line({ amount: '12.50' }))).toBe(1_250);
  });

  it('subtotal rows sum the item rows since the previous subtotal', () => {
    const lines = [
      line({ qty: '1', rate: '10' }),
      line({ kind: 'subtotal' }),
      line({ qty: '2', rate: '5' }),
      line({ qty: '1', rate: '1' }),
      line({ kind: 'subtotal' }),
    ];
    expect(subtotalFor(lines, 1)).toBe(1_000);
    expect(subtotalFor(lines, 4)).toBe(1_100);
    expect(totalsFor({ lines, discountKind: 'percent', discountValue: '' }, 0).subtotal).toBe(2_100);
  });

  it('requires a customer and at least one line', () => {
    const r = invoiceSchema.safeParse(defaultInvoice('1043'));
    expect(r.success).toBe(false);
    const paths = r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('customerId');
    expect(paths).toContain('lines');
  });

  it('rejects a due date before the invoice date', () => {
    const v = {
      ...defaultInvoice('1043'),
      customerId: 'c01',
      lines: [line({ description: 'x', amount: '1' })],
    };
    v.dueDate = '2000-01-01';
    const r = invoiceSchema.safeParse(v);
    expect(r.success).toBe(false);
  });
});

describe('invoice ↔ engine mapping and status', () => {
  const values = {
    ...defaultInvoice('', new Date(2026, 11, 1)),
    customerId: '1',
    termId: '3',
    taxRateId: '4',
    discountKind: 'percent' as const,
    discountValue: '10',
    lines: [
      line({ productId: '1000', description: 'Tent', qty: '2', rate: '850', taxable: true }),
      line({ productId: '1001', amount: '12.50' }),
      line({ kind: 'subtotal' }),
      line({}),
    ],
  };

  it('builds the engine input: product lines only, amount-only lines as qty 1, tax on taxable lines', () => {
    const input = toInvoiceInput(values, { sendTerms: true });
    expect(input.termId).toBe('3');
    expect(input.discount).toEqual({ kind: 'percent', value: 10 });
    expect(input.lines).toEqual([
      { productId: '1000', description: 'Tent', qty: 2, rate: 850, taxRateId: '4' },
      { productId: '1001', description: '', qty: 1, rate: 12.5, taxRateId: null },
    ]);
    expect(toInvoiceInput(values, { sendTerms: false })).not.toHaveProperty('termId');
  });

  it('caps a percent discount at 100% and refuses more on save', () => {
    const lines = [line({ productId: '1', qty: '1', rate: '50' })];
    expect(totalsFor({ lines, discountKind: 'percent', discountValue: '150' }, 0).discount).toBe(5_000);
    const r = invoiceSchema.safeParse({ ...values, discountValue: '150' });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join('.'))).toContain('discountValue');
  });

  it('starts with no term (due on the invoice date) when none was chosen', () => {
    const v = defaultInvoice('', new Date(2026, 11, 12), null);
    expect(v.termId).toBe('');
    expect(v.dueDate).toBe('2026-12-12');
    expect(toInvoiceInput({ ...v, customerId: '1' }, { sendTerms: true }).termId).toBeNull();
  });

  it('requires a product on every non-empty line', () => {
    const r = invoiceSchema.safeParse({ ...values, lines: [line({ description: 'orphan' })] });
    expect(r.success ? [] : r.error.issues.map((i) => i.message)).toContain(
      'Choose a product or service on line 1',
    );
  });

  it('round-trips a saved invoice into the form', () => {
    const v = fromInvoiceDetail({
      id: '1',
      invoiceNo: '1001',
      customerId: '1',
      customerName: 'Lakeside Tent Co',
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-31',
      total: 170_000,
      balance: 170_000,
      paid: 0,
      delivered: true,
      termId: null,
      poNumber: 'PO-7',
      message: 'Thanks',
      discount: null,
      lines: [{ productId: '1000', description: 'Tent', qty: 2, rate: 850, amount: 170_000, taxRateId: '4' }],
      subtotal: 170_000,
    });
    expect(v).toMatchObject({ termId: '', taxRateId: '4', poNumber: 'PO-7', messageOnInvoice: 'Thanks' });
    expect(v.lines[0]).toMatchObject({
      productId: '1000',
      qty: '2',
      rate: '850',
      amount: '1700.00',
      taxable: true,
    });
    expect(v.lines).toHaveLength(2);
  });

  it('labels status like the QBO invoices list', () => {
    const s = {
      id: '1',
      invoiceNo: '1',
      customerId: '1',
      customerName: '',
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-10',
      total: 1000,
      balance: 1000,
      paid: 0,
      delivered: true,
    };
    expect(invoiceStatus(s, '2026-12-12')).toEqual({ label: 'Overdue 2 days', tone: 'danger' });
    expect(invoiceStatus(s, '2026-12-09').label).toBe('Due in 1 day');
    expect(invoiceStatus(s, '2026-12-10').label).toBe('Due today');
    expect(invoiceStatus({ ...s, paid: 400, balance: 600 }, '2026-12-01').label).toBe('Partially paid');
    expect(invoiceStatus({ ...s, paid: 1000, balance: 0 }, '2026-12-20').label).toBe('Paid');
  });
});

describe('lineSubCent', () => {
  it('warns when qty × rate is not whole cents', () => {
    expect(lineSubCent(line({ qty: '3', rate: '0.125' }))).toBe(true);
    expect(lineSubCent(line({ qty: '4', rate: '0.125' }))).toBe(false);
    expect(lineSubCent(line({ qty: '', rate: '0.125', amount: '0.13' }))).toBe(false);
    expect(lineSubCent(line({ kind: 'subtotal', qty: '3', rate: '0.125' }))).toBe(false);
  });
});

describe('invoices with only picked extras (B3 delayed, M7-3b billable)', () => {
  it('drops the “no product line” error when the engine adds the lines itself', () => {
    const values = { ...defaultInvoice('1'), customerId: 'c1' };
    const parsed = invoiceSchema.safeParse(values);
    expect(parsed.success).toBe(false);
    const r = { values: {}, errors: { lines: { type: 'custom', message: NO_LINES_MESSAGE } } };
    expect(withoutNoLinesError(r, values)).toEqual({ values, errors: {} });
    const other = {
      values: {},
      errors: { ...r.errors, customerId: { type: 'x', message: 'Choose a customer' } },
    };
    expect(withoutNoLinesError(other, values)).toEqual({
      values: {},
      errors: { customerId: { type: 'x', message: 'Choose a customer' } },
    });
    const lineProblem = { values: {}, errors: { lines: { type: 'custom', message: 'Choose a product' } } };
    expect(withoutNoLinesError(lineProblem, values)).toBe(lineProblem);
  });
});
