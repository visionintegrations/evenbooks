import { describe, expect, it } from 'vitest';
import type { Account } from '@/data/types';
import { newLine } from '@/features/invoices/invoice-schema';
import {
  applyCreditProblems,
  checkNumberAllowed,
  creditMemoSchema,
  creditRefundProblems,
  defaultSalesForm,
  depositChoices,
  fromSalesDoc,
  refundChoices,
  salesFormAbilities,
  salesFormSchema,
  salesFormTotals,
  schemaFor,
  toCreditMemoInput,
  toRefundReceiptEdit,
  toRefundReceiptInput,
  toSalesReceiptInput,
  type SalesFormValues,
} from './sales-form-logic';

const line = (over: Partial<ReturnType<typeof newLine>>) => ({ ...newLine(), ...over });

const filled = (over: Partial<SalesFormValues> = {}): SalesFormValues => ({
  ...defaultSalesForm('uf', new Date('2026-12-14T12:00:00')),
  customerId: 'c1',
  taxRateId: 't8',
  lines: [
    line({ productId: 'p1', description: 'Tour', qty: '2', rate: '50', amount: '100.00', taxable: true }),
    line({ productId: 'p2', qty: '', rate: '', amount: '20', taxable: false }),
    newLine(),
  ],
  ...over,
});

const account = (id: string, accountType: string, active = true): Account =>
  ({ id, name: id, accountType, active, balance: 1000 }) as Account;

describe('sales form totals', () => {
  it('adds tax on the taxable lines only, like the invoice', () => {
    const t = salesFormTotals(filled(), 8);
    expect(t).toMatchObject({ subtotal: 12_000, tax: 800, total: 12_800 });
  });

  it('takes a percent discount before tax, spread over the taxable share', () => {
    const t = salesFormTotals(filled({ discountKind: 'percent', discountValue: '10' }), 8);
    expect(t).toMatchObject({
      subtotal: 12_000,
      discount: 1200,
      taxableSubtotal: 9000,
      tax: 720,
      total: 11_520,
    });
  });
});

describe('sales form schema', () => {
  it('needs a customer, an account and at least one product line', () => {
    const r = salesFormSchema.safeParse({ ...defaultSalesForm(''), lines: [newLine()] });
    expect(r.success).toBe(false);
    const paths = r.success ? [] : r.error.issues.map((i) => i.path[0]);
    expect(paths).toEqual(expect.arrayContaining(['customerId', 'accountId', 'lines']));
  });

  it('refuses a line with an amount but no product, and a discount above 100%', () => {
    const r = salesFormSchema.safeParse(
      filled({ lines: [line({ amount: '5' })], discountKind: 'percent', discountValue: '120' }),
    );
    const messages = r.success ? [] : r.error.issues.map((i) => i.message);
    expect(messages).toEqual(
      expect.arrayContaining(['Choose a product or service on line 1', 'A discount can’t be more than 100%']),
    );
  });

  it('accepts a complete receipt', () => {
    expect(salesFormSchema.safeParse(filled()).success).toBe(true);
  });
});

describe('wire mapping per kind', () => {
  it('maps a sales receipt: taxed lines carry the rate, amount-only lines post as qty 1', () => {
    const input = toSalesReceiptInput(
      filled({ paymentMethod: 'cash', referenceNo: ' R-7 ', classId: 'cl', locationId: '' }),
    );
    expect(input).toEqual({
      customerId: 'c1',
      date: '2026-12-14',
      number: '',
      lines: [
        { productId: 'p1', description: 'Tour', qty: 2, rate: 50, taxRateId: 't8' },
        { productId: 'p2', description: '', qty: 1, rate: 20, taxRateId: null },
      ],
      discount: null,
      message: '',
      memo: '',
      paymentMethod: 'cash',
      classId: 'cl',
      locationId: null,
      depositAccountId: 'uf',
      referenceNo: 'R-7',
    });
  });

  it('maps a refund receipt and drops the check no. when the account is not a bank', () => {
    const v = filled({ accountId: 'chk', checkNumber: '1001', discountKind: 'value', discountValue: '5' });
    expect(toRefundReceiptInput(v, true)).toMatchObject({
      refundAccountId: 'chk',
      checkNumber: '1001',
      discount: { kind: 'value', value: 5 },
    });
    expect(toRefundReceiptInput(v, false).checkNumber).toBe('');
    expect(toRefundReceiptEdit({ ...v, message: ' hi ', paymentMethod: '' }, true)).toEqual({
      message: 'hi',
      memo: '',
      paymentMethod: null,
      checkNumber: '1001',
    });
  });

  it('turns a saved refund receipt back into read-only form values', () => {
    const v = fromSalesDoc({
      id: '4',
      customerId: 'c1',
      customerName: 'Harbor Kayaks',
      date: '2026-12-14',
      number: 'CN-4',
      lines: [{ productId: 'p1', description: 'Tour', qty: 2, rate: 50, taxRateId: 't8', amount: 10_000 }],
      discount: { kind: 'percent', value: 10 },
      message: 'm',
      memo: 'n',
      paymentMethod: 'check',
      classId: null,
      locationId: 'l1',
      total: 9720,
      voided: false,
      refundAccountId: 'chk',
      checkNumber: '1001',
    });
    expect(v).toMatchObject({
      accountId: 'chk',
      checkNumber: '1001',
      paymentMethod: 'check',
      taxRateId: 't8',
      discountValue: '10',
      locationId: 'l1',
      lines: [{ productId: 'p1', qty: '2', rate: '50', amount: '100.00', taxable: true }],
    });
  });
});

describe('account choices', () => {
  it('puts Undeposited Funds first as the Deposit to default', () => {
    const r = depositChoices([
      { id: 'b', name: 'Checking', isUndepositedFunds: false },
      { id: 'uf', name: 'Undeposited Funds', isUndepositedFunds: true },
    ]);
    expect(r.defaultId).toBe('uf');
    expect(r.options.map((o) => o.id)).toEqual(['uf', 'b']);
  });

  it('offers only active bank, cash and credit card accounts to refund from, never Undeposited Funds', () => {
    const r = refundChoices(
      [
        account('bank', 'bank'),
        account('card', 'credit-card'),
        account('cash', 'cash'),
        account('uf', 'cash'),
        account('ar', 'accounts-receivable'),
        account('old', 'bank', false),
      ],
      new Set(['uf']),
    );
    expect(r.map((a) => a.id)).toEqual(['bank', 'card', 'cash']);
    expect(checkNumberAllowed(account('bank', 'bank'))).toBe(true);
    expect(checkNumberAllowed(account('card', 'credit-card'))).toBe(false);
  });
});

describe('abilities', () => {
  it('needs credit note Create and Refund for a refund receipt, SaleReceipt for a sales receipt', () => {
    const only = (pairs: string[]) => (s: string, a: string) => pairs.includes(`${s}:${a}`);
    expect(salesFormAbilities(only(['CreditNote:Create']), 'refund-receipt').create).toBe(false);
    expect(
      salesFormAbilities(
        only(['CreditNote:Create', 'CreditNote:Refund', 'CreditNote:Delete']),
        'refund-receipt',
      ),
    ).toEqual({ create: true, edit: false, void: true });
    expect(salesFormAbilities(only(['SaleReceipt:Delete']), 'sales-receipt')).toEqual({
      create: false,
      edit: false,
      void: true,
    });
  });
});

describe('P4d credit memo', () => {
  it('needs no account, but still a customer and a product line', () => {
    expect(creditMemoSchema.safeParse(filled({ accountId: '' })).success).toBe(true);
    expect(schemaFor('credit-memo')).toBe(creditMemoSchema);
    expect(schemaFor('sales-receipt')).toBe(salesFormSchema);
    const r = creditMemoSchema.safeParse({ ...defaultSalesForm(''), lines: [newLine()] });
    const paths = r.success ? [] : r.error.issues.map((i) => i.path[0]);
    expect(paths).toEqual(expect.arrayContaining(['customerId', 'lines']));
    expect(paths).not.toContain('accountId');
  });

  it('maps to the credit memo input without a payment method', () => {
    const input = toCreditMemoInput(filled({ paymentMethod: 'cash', message: ' Sorry ', memo: ' Damaged ' }));
    expect(input).toMatchObject({
      customerId: 'c1',
      paymentMethod: null,
      message: 'Sorry',
      memo: 'Damaged',
      lines: [
        { productId: 'p1', qty: 2, rate: 50, taxRateId: 't8' },
        { productId: 'p2', qty: 1, rate: 20, taxRateId: null },
      ],
    });
    expect(input).not.toHaveProperty('depositAccountId');
  });

  it('reads a saved credit memo back without an account', () => {
    const v = fromSalesDoc({
      id: '30',
      customerId: 'c1',
      customerName: 'Harbor Kayaks',
      date: '2026-12-14',
      number: 'CN-30',
      lines: [{ productId: 'p1', description: '', qty: 1, rate: 50, taxRateId: null, amount: 5_000 }],
      discount: null,
      message: '',
      memo: '',
      paymentMethod: null,
      classId: null,
      locationId: null,
      total: 5_000,
      remaining: 2_000,
      voided: false,
    });
    expect(v.accountId).toBe('');
    expect(v.lines[0]).toMatchObject({ productId: 'p1', amount: '50.00' });
  });

  it('refuses applying more than the credit left or an invoice’s balance', () => {
    const invs = [
      { id: 'i1', invoiceNo: '1001', balance: 4_000 },
      { id: 'i2', invoiceNo: '1002', balance: 1_000 },
    ];
    expect(applyCreditProblems(3_000, { i1: 2_000, i2: 1_000 }, invs)).toEqual([]);
    expect(applyCreditProblems(3_000, { i1: 2_500, i2: 1_000 }, invs)).toEqual([
      'The amounts add up to more than the credit left on this memo.',
    ]);
    expect(applyCreditProblems(9_000, { i2: 1_500 }, invs)).toEqual([
      'Invoice 1002: the amount is more than its open balance.',
    ]);
    expect(applyCreditProblems(3_000, {}, invs)).toEqual(['Enter an amount for at least one invoice.']);
  });

  it('refuses a refund above the credit left, without an account or amount', () => {
    expect(creditRefundProblems(2_400, 2_400, 'a1', '2026-12-15')).toEqual([]);
    expect(creditRefundProblems(2_400, 2_401, 'a1', '2026-12-15')).toEqual([
      'The refund is more than the credit left on this memo.',
    ]);
    expect(creditRefundProblems(2_400, null, '', '')).toHaveLength(3);
  });

  it('maps credit memo abilities to the CreditNote subject', () => {
    const can = (subject: string, action: string) => subject === 'CreditNote' && action !== 'Delete';
    expect(salesFormAbilities(can, 'credit-memo')).toEqual({ create: true, edit: true, void: false });
  });
});
