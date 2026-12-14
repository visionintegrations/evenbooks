import { CreditNoteAccrualGL } from './CreditNoteAccrualGL';
import { CreditNote } from '../models/CreditNote';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { documentTaxWithheld } from '@/modules/ob/SalesTax/documentTax.utils';

/**
 * Evenbooks P4a (D1): a credit memo posts Dr Sales Tax Payable per taxed line, mirroring the
 * invoice in reverse, and its A/R row (and so its remaining credit) includes exclusive tax.
 */
const AR = 1;
const TAX = 2;
const DISCOUNT = 3;
const OTHER = 4;
const SALES = 400;
const CLASS_TAG = { categoryId: 1, optionId: 11 };

type Line = {
  rate: number;
  taxRate?: number;
  taxRateId?: number;
  trackingCategories?: any[];
};

const creditNote = (
  lines: Line[],
  opts: { inclusive?: boolean; [k: string]: any } = {},
): CreditNote => {
  const inclusive = !!opts.inclusive;
  const entries = lines.map((l, i) =>
    ItemEntry.fromJson({
      index: i + 1,
      itemId: 100 + i,
      sellAccountId: SALES,
      quantity: 1,
      rate: l.rate,
      discount: 0,
      taxRate: l.taxRate ?? null,
      taxRateId: l.taxRateId ?? null,
      isInclusiveTax: inclusive,
      trackingCategories: l.trackingCategories ?? null,
    } as any),
  );
  const amount = lines.reduce((s, l) => s + l.rate, 0);
  const { inclusive: _i, ...rest } = opts;
  return CreditNote.fromJson({
    id: 1,
    customerId: 5,
    creditNoteDate: '2026-12-01',
    creditNoteNumber: 'CN-1',
    currencyCode: 'USD',
    exchangeRate: 1,
    openedAt: '2026-12-01 00:00:00',
    discount: 0,
    discountType: 'amount',
    adjustment: 0,
    refundedAmount: 0,
    invoicesAmount: 0,
    amount,
    isInclusiveTax: inclusive,
    taxAmountWithheld: documentTaxWithheld(entries),
    entries,
    ...rest,
  } as any);
};

const glOf = (cn: CreditNote) =>
  new CreditNoteAccrualGL(cn)
    .setARAccountId(AR)
    .setDiscountAccountId(DISCOUNT)
    .setAdjustmentAccountId(OTHER)
    .setTaxPayableAccountId(TAX)
    .getCreditNoteGLEntries();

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

describe('CreditNoteAccrualGL sales tax (P4a D1)', () => {
  it('exclusive: Dr sales 50, tax 4 / Cr A/R 54; remaining 54', () => {
    const cn = creditNote([{ rate: 50, taxRate: 8, taxRateId: 7 }]);
    const gl = glOf(cn);

    expect(sum(gl, AR, 'credit')).toBe(54);
    expect(sum(gl, SALES, 'debit')).toBe(50);
    expect(sum(gl, TAX, 'debit')).toBe(4);
    expect(gl.find((e) => e.accountId === TAX).taxRateId).toBe(7);
    expect(cn.creditsRemaining).toBe(54);
    expect(balanced(gl)).toBe(true);
  });

  it('inclusive: Dr sales 50, tax 4 / Cr A/R 54', () => {
    const cn = creditNote([{ rate: 54, taxRate: 8, taxRateId: 7 }], {
      inclusive: true,
    });
    const gl = glOf(cn);

    expect(sum(gl, AR, 'credit')).toBe(54);
    expect(sum(gl, SALES, 'debit')).toBe(50);
    expect(sum(gl, TAX, 'debit')).toBe(4);
    expect(cn.creditsRemaining).toBe(54);
    expect(balanced(gl)).toBe(true);
  });

  it('no tax: no tax row, same totals as before', () => {
    const cn = creditNote([{ rate: 100 }]);
    const gl = glOf(cn);

    expect(gl.filter((e) => e.accountId === TAX)).toHaveLength(0);
    expect(sum(gl, AR, 'credit')).toBe(100);
    expect(balanced(gl)).toBe(true);
  });

  it('discount and adjustment with exclusive tax balance, remaining = A/R row', () => {
    const cn = creditNote([{ rate: 100, taxRate: 8, taxRateId: 7 }], {
      discount: 10,
      adjustment: -3,
    });
    const gl = glOf(cn);

    expect(sum(gl, AR, 'credit')).toBe(95);
    expect(cn.creditsRemaining).toBe(95);
    expect(balanced(gl)).toBe(true);
  });

  it('exchange rate multiplies every row', () => {
    const cn = creditNote([{ rate: 50, taxRate: 8, taxRateId: 7 }], {
      exchangeRate: 3,
    });
    const gl = glOf(cn);

    expect(sum(gl, AR, 'credit')).toBe(162);
    expect(sum(gl, TAX, 'debit')).toBe(12);
    expect(balanced(gl)).toBe(true);
  });

  it('tax rows carry the line tags', () => {
    const cn = creditNote([
      { rate: 50, taxRate: 8, taxRateId: 7, trackingCategories: [CLASS_TAG] },
    ]);
    const taxRow = glOf(cn).find((e) => e.accountId === TAX);
    expect(taxRow.trackingCategories).toEqual([CLASS_TAG]);
  });

  it('odd cents, three inclusive lines of 3.33 at 8.875% balance', () => {
    const cn = creditNote(
      [1, 2, 3].map(() => ({ rate: 3.33, taxRate: 8.875, taxRateId: 7 })),
      { inclusive: true },
    );
    const gl = glOf(cn);

    expect(cn.taxAmountWithheld).toBe(0.81);
    expect(sum(gl, AR, 'credit')).toBe(9.99);
    expect(sum(gl, TAX, 'debit')).toBe(0.81);
    expect(sum(gl, SALES, 'debit')).toBe(9.18);
    expect(balanced(gl)).toBe(true);
  });

  it('odd cents, three exclusive lines of 3.33 at 8.875% balance', () => {
    const cn = creditNote(
      [1, 2, 3].map(() => ({ rate: 3.33, taxRate: 8.875, taxRateId: 7 })),
    );
    const gl = glOf(cn);

    expect(sum(gl, AR, 'credit')).toBe(10.89);
    expect(cn.creditsRemaining).toBe(10.89);
    expect(balanced(gl)).toBe(true);
  });
});
