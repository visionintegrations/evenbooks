import { SaleReceiptGL } from './SaleReceiptGL';
import { SaleReceipt } from '../models/SaleReceipt';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { documentTaxWithheld } from '@/modules/ob/SalesTax/documentTax.utils';

/**
 * Evenbooks P4a (D1): a sales receipt posts Cr Sales Tax Payable per taxed line, mirroring the
 * invoice, and every ledger balances with line tax rounded to cents.
 */
const DEPOSIT = 10;
const TAX = 2;
const DISCOUNT = 3;
const OTHER = 4;
const SALES = 400;
const CLASS_TAG = { categoryId: 1, optionId: 11 };

type Line = {
  rate: number;
  quantity?: number;
  taxRate?: number;
  taxRateId?: number;
  trackingCategories?: any[];
};

const receipt = (
  lines: Line[],
  opts: { inclusive?: boolean; [k: string]: any } = {},
): SaleReceipt => {
  const inclusive = !!opts.inclusive;
  const entries = lines.map((l, i) =>
    ItemEntry.fromJson({
      index: i + 1,
      itemId: 100 + i,
      sellAccountId: SALES,
      quantity: l.quantity ?? 1,
      rate: l.rate,
      discount: 0,
      taxRate: l.taxRate ?? null,
      taxRateId: l.taxRateId ?? null,
      isInclusiveTax: inclusive,
      trackingCategories: l.trackingCategories ?? null,
    } as any),
  );
  const amount = lines.reduce((s, l) => s + (l.quantity ?? 1) * l.rate, 0);
  const { inclusive: _i, ...rest } = opts;
  return SaleReceipt.fromJson({
    id: 1,
    customerId: 5,
    receiptDate: '2026-12-01',
    receiptNumber: 'SR-1',
    currencyCode: 'USD',
    exchangeRate: 1,
    depositAccountId: DEPOSIT,
    discount: 0,
    discountType: 'amount',
    adjustment: 0,
    amount,
    isInclusiveTax: inclusive,
    taxAmountWithheld: documentTaxWithheld(entries),
    entries,
    ...rest,
  } as any);
};

const glOf = (r: SaleReceipt) =>
  new SaleReceiptGL(r)
    .setDiscountAccountId(DISCOUNT)
    .setOtherChargesAccountId(OTHER)
    .setTaxPayableAccountId(TAX)
    .getIncomeGLEntries();

const sum = (entries: any[], acc: number, side: 'debit' | 'credit') =>
  Math.round(
    entries
      .filter((e) => e.accountId === acc)
      .reduce((s, e) => s + (e[side] || 0), 0) * 1000,
  ) / 1000;

const balanced = (entries: any[]) => {
  const d = entries.reduce((s, e) => s + (e.debit || 0), 0);
  const c = entries.reduce((s, e) => s + (e.credit || 0), 0);
  return Math.round(d * 1000) === Math.round(c * 1000);
};

describe('SaleReceiptGL sales tax (P4a D1)', () => {
  it('exclusive tax: Dr deposit 108 / Cr sales 100, tax 8', () => {
    const r = receipt([{ rate: 100, taxRate: 8, taxRateId: 7 }]);
    const gl = glOf(r);

    expect(r.total).toBe(108);
    expect(sum(gl, DEPOSIT, 'debit')).toBe(108);
    expect(sum(gl, SALES, 'credit')).toBe(100);
    expect(sum(gl, TAX, 'credit')).toBe(8);
    expect(gl.find((e) => e.accountId === TAX).taxRateId).toBe(7);
    expect(balanced(gl)).toBe(true);
  });

  it('inclusive tax: Dr deposit 108 / Cr sales 100, tax 8', () => {
    const r = receipt([{ rate: 108, taxRate: 8, taxRateId: 7 }], {
      inclusive: true,
    });
    const gl = glOf(r);

    expect(r.total).toBe(108);
    expect(sum(gl, DEPOSIT, 'debit')).toBe(108);
    expect(sum(gl, SALES, 'credit')).toBe(100);
    expect(sum(gl, TAX, 'credit')).toBe(8);
    expect(balanced(gl)).toBe(true);
  });

  it('no tax: same rows as before, no tax row', () => {
    const r = receipt([{ rate: 100 }, { rate: 50 }]);
    const gl = glOf(r);

    expect(gl.filter((e) => e.accountId === TAX)).toHaveLength(0);
    expect(gl.filter((e) => e.accountId === SALES)).toHaveLength(2);
    expect(sum(gl, DEPOSIT, 'debit')).toBe(150);
    expect(balanced(gl)).toBe(true);
  });

  it('discount and adjustment with exclusive tax balance', () => {
    const r = receipt([{ rate: 100, taxRate: 8, taxRateId: 7 }], {
      discount: 10,
      adjustment: 2,
    });
    const gl = glOf(r);

    expect(sum(gl, DEPOSIT, 'debit')).toBe(100);
    expect(sum(gl, DISCOUNT, 'debit')).toBe(10);
    expect(sum(gl, OTHER, 'credit')).toBe(2);
    expect(sum(gl, TAX, 'credit')).toBe(8);
    expect(balanced(gl)).toBe(true);
  });

  it('exchange rate multiplies every row', () => {
    const r = receipt([{ rate: 100, taxRate: 8, taxRateId: 7 }], {
      exchangeRate: 2,
    });
    const gl = glOf(r);

    expect(sum(gl, DEPOSIT, 'debit')).toBe(216);
    expect(sum(gl, TAX, 'credit')).toBe(16);
    expect(balanced(gl)).toBe(true);
  });

  it('tax rows carry the line tags', () => {
    const r = receipt([
      { rate: 100, taxRate: 8, taxRateId: 7, trackingCategories: [CLASS_TAG] },
    ]);
    const taxRow = glOf(r).find((e) => e.accountId === TAX);
    expect(taxRow.trackingCategories).toEqual([CLASS_TAG]);
  });

  it('odd cents, three inclusive lines of 3.33 at 8.875%: rows balance at 2-decimal line tax', () => {
    const lines = [1, 2, 3].map(() => ({
      rate: 3.33,
      taxRate: 8.875,
      taxRateId: 7,
    }));
    const r = receipt(lines, { inclusive: true });
    const gl = glOf(r);

    expect(r.taxAmountWithheld).toBe(0.81);
    expect(sum(gl, DEPOSIT, 'debit')).toBe(9.99);
    expect(sum(gl, TAX, 'credit')).toBe(0.81);
    expect(sum(gl, SALES, 'credit')).toBe(9.18);
    expect(balanced(gl)).toBe(true);
  });

  it('odd cents, three exclusive lines of 3.33 at 8.875%: total uses the rounded line tax', () => {
    const lines = [1, 2, 3].map(() => ({
      rate: 3.33,
      taxRate: 8.875,
      taxRateId: 7,
    }));
    const r = receipt(lines);
    const gl = glOf(r);

    expect(r.taxAmountWithheld).toBe(0.9);
    expect(sum(gl, DEPOSIT, 'debit')).toBe(10.89);
    expect(sum(gl, TAX, 'credit')).toBe(0.9);
    expect(balanced(gl)).toBe(true);
  });
});
