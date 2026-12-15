import {
  chargeInvoiceEntries,
  chargeMarkupPercent,
  isIncomeAccountType,
  planRebuild,
  resolveTripIncomeAccountId,
} from './Billables.utils';
import { sourceViewer } from './Billables.controller';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return { type: e.errorType, payload: e.payload };
  }
  return null;
};

describe('Evenbooks M7-3d-c trip charges on invoices', () => {
  describe('markup', () => {
    it('trip charges never take the default markup', () => {
      expect(chargeMarkupPercent('trip', undefined, 10_000)).toBe(0);
      expect(chargeMarkupPercent('trip', null, 10_000)).toBe(0);
      expect(chargeMarkupPercent('trip', '', 10_000)).toBe(0);
      expect(chargeMarkupPercent('trip', 0, 10_000)).toBe(0);
      expect(chargeMarkupPercent('trip', '0', 10_000)).toBe(0);
    });
    it('a non-zero markup on a trip charge is refused', () => {
      expect(code(() => chargeMarkupPercent('trip', 5, 0))).toEqual({
        type: 'BILLABLE_MARKUP_INVALID',
        payload: { value: 5, reason: 'trip' },
      });
    });
    it('expense and bill charges keep the M7-3b rule', () => {
      expect(chargeMarkupPercent('expense', undefined, 10_000)).toBe(10_000);
      expect(chargeMarkupPercent('bill', '12.5', 10_000)).toBe(12_500);
      expect(code(() => chargeMarkupPercent('bill', -1, 0))?.type).toBe(
        'BILLABLE_MARKUP_INVALID',
      );
    });
  });

  it('a trip line credits its own income account; markup lines only for others', () => {
    const { entries, links } = chargeInvoiceEntries(
      [
        { id: 1, description: 'Materials', costMilli: 200_000, markup: 20_000 },
        {
          id: 2,
          description: 'Mileage 2025-02-03: 120 mi at 0.80/mi',
          costMilli: 96_000,
          markup: 0,
          incomeAccountId: 77,
        },
      ],
      0,
      { incomeAccountId: 40, markupAccountId: 41 },
    );
    expect(entries).toEqual([
      {
        index: 1,
        description: 'Materials',
        quantity: 1,
        rate: 200,
        sellAccountId: 40,
      },
      {
        index: 2,
        description: 'Markup',
        quantity: 1,
        rate: 20,
        sellAccountId: 41,
      },
      {
        index: 3,
        description: 'Mileage 2025-02-03: 120 mi at 0.80/mi',
        quantity: 1,
        rate: 96,
        sellAccountId: 77,
      },
    ]);
    expect(links).toEqual([
      { id: 1, lineIndex: 1, markupLineIndex: 2 },
      { id: 2, lineIndex: 3, markupLineIndex: null },
    ]);
  });

  it('the rebuild plan keeps a billed trip charge and re-prices an unbilled one', () => {
    const desired = {
      sourceType: 'trip' as const,
      sourceId: 7,
      sourceLineIndex: 1,
      customerId: 5,
      projectId: null,
      description: 'Mileage',
      costAmount: 100,
      currencyCode: 'USD',
    };
    const billed = { ...desired, id: 1, costAmount: 96, status: 'billed' };
    expect(planRebuild([billed], [desired])).toEqual({
      inserts: [],
      updates: [],
      deleteIds: [],
    });
    expect(planRebuild([billed], [])).toEqual({
      inserts: [],
      updates: [],
      deleteIds: [],
    });
    const open = { ...billed, status: 'unbilled' };
    expect(planRebuild([open], [desired]).updates).toEqual([
      {
        id: 1,
        patch: {
          customerId: 5,
          projectId: null,
          description: 'Mileage',
          costAmount: 100,
          currencyCode: 'USD',
        },
      },
    ]);
    expect(planRebuild([open], []).deleteIds).toEqual([1]);
  });

  it('trip cost and source details need Mileage View', () => {
    const can = (subjects: string[]) => ({
      ability: { can: (_a: string, s: string) => subjects.includes(s) } as any,
    });
    expect(sourceViewer(can(['Mileage']))('trip')).toBe(true);
    expect(sourceViewer(can(['Expense']))('trip')).toBe(false);
  });
});

describe('M7-3d-c trip income account', () => {
  it('uses the mileage account only while it is an income or other-income account', () => {
    expect(
      resolveTripIncomeAccountId({ id: 77, accountType: 'income' }, 40),
    ).toBe(77);
    expect(
      resolveTripIncomeAccountId({ id: 78, accountType: 'other-income' }, 40),
    ).toBe(78);
    // Anything else falls back to the billable expense income account.
    expect(
      resolveTripIncomeAccountId({ id: 79, accountType: 'expense' }, 40),
    ).toBe(40);
    expect(resolveTripIncomeAccountId(null, 40)).toBe(40);
    expect(resolveTripIncomeAccountId(undefined, null)).toBe(null);
  });
  it('knows the income account types', () => {
    expect(isIncomeAccountType('income')).toBe(true);
    expect(isIncomeAccountType('other-income')).toBe(true);
    expect(isIncomeAccountType('accounts-receivable')).toBe(false);
    expect(isIncomeAccountType(undefined)).toBe(false);
  });
});
