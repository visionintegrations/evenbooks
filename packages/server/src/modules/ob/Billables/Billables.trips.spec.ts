import {
  chargeInvoiceEntries,
  chargeMarkupPercent,
  isIncomeAccountType,
  planRebuild,
  rematchCharges,
  resolveTripIncomeAccountId,
} from './Billables.utils';
import { sourceViewer } from './Billables.controller';
import { BillableChargesService } from './BillableCharges.service';
import { OB_BILLABLE_CHARGES_RELEASED } from './Billables.events';
import { BillableInvoiceLinkSubscriber } from './BillableInvoiceLink.subscriber';
import { pendingBillableLinks, versionOf } from './BillableInvoices.service';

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

describe('M7-3d-c trip lines on an edited invoice', () => {
  const tripCharge = {
    id: 9,
    sourceType: 'trip',
    description: 'Mileage 2025-02-03: 120 mi at 0.80/mi',
    costAmount: 96,
    invoiceLineIndex: 1,
    invoiceMarkupLineIndex: null,
  };
  const line = (rate: number) => ({
    index: 1,
    description: 'Mileage 2025-02-03: 120 mi at 0.80/mi',
    quantity: 1,
    rate,
  });

  it('keeps an unchanged trip line with no markup', () => {
    expect(rematchCharges([tripCharge], [line(96)]).keep).toEqual([
      { id: 9, markupAmount: 0, lineIndex: 1, markupLineIndex: null },
    ]);
  });

  it('refuses a changed trip line amount (a trip carries no markup)', () => {
    expect(code(() => rematchCharges([tripCharge], [line(100)]))).toEqual({
      type: 'BILLABLE_MARKUP_INVALID',
      payload: { value: 4, reason: 'trip', id: 9 },
    });
  });

  it('an expense line still turns the difference into markup', () => {
    const exp = { ...tripCharge, sourceType: 'expense' };
    expect(rematchCharges([exp], [line(100)]).keep[0].markupAmount).toBe(4);
  });
});

/** Fake charge model: records patches; `findById(id).patch(p)` updates the row in place. */
const chargeStore = (rows: any[]) => {
  const patches: Array<{ id: number; patch: any }> = [];
  const model = () => ({
    query: () => ({
      findById: (id: number) => ({
        patch: async (p: any) => {
          patches.push({ id, patch: p });
          Object.assign(rows.find((r) => r.id === id) ?? {}, p);
        },
      }),
      whereIn: () => ({
        orderBy: () => ({ forUpdate: async () => rows }),
      }),
    }),
  });
  return { model, patches };
};

const service = (rows: any[], increments: any[] = []) => {
  const store = chargeStore(rows);
  const emitted: Array<{ event: string; payload: any }> = [];
  const expenseModel = () => ({
    query: () => ({
      where: (_c: string, id: number) => ({
        increment: async (col: string, by: number) =>
          increments.push({ id, col, by }),
      }),
    }),
  });
  const emitter = {
    emitAsync: async (event: string, payload: any) => {
      emitted.push({ event, payload });
      return [];
    },
  };
  const svc = new BillableChargesService(
    store.model as any,
    (() => null) as any,
    expenseModel as any,
    (() => null) as any,
    (() => null) as any,
    (() => null) as any,
    emitter as any,
  );
  return { svc, emitted, patches: store.patches };
};

describe('M7-3d-c releasing trip charges', () => {
  const billed = (over: Record<string, unknown>) => ({
    id: 1,
    sourceId: 7,
    sourceLineIndex: 1,
    status: 'billed',
    invoiceId: 3,
    costAmount: 96,
    ...over,
  });

  it('announces the released charges in the same transaction', async () => {
    const trx = {} as any;
    const rows = [
      billed({ id: 1, sourceType: 'trip' }),
      billed({ id: 2, sourceType: 'expense', sourceId: 8, costAmount: 50 }),
      { ...billed({ id: 3, sourceType: 'trip' }), status: 'unbilled' },
    ];
    const increments: any[] = [];
    const { svc, emitted, patches } = service(rows, increments);
    await svc.releaseCharges(rows as any, trx);
    // Expense and bill release exactly as before: unbilled, invoiced amount reduced.
    expect(patches.map((p) => p.id)).toEqual([1, 2]);
    expect(patches[1].patch).toMatchObject({
      status: 'unbilled',
      invoiceId: null,
    });
    expect(increments).toEqual([{ id: 8, col: 'invoiced_amount', by: -50 }]);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event).toBe(OB_BILLABLE_CHARGES_RELEASED);
    expect(emitted[0].payload.trx).toBe(trx);
    expect(emitted[0].payload.charges.map((c: any) => c.id)).toEqual([1, 2]);
  });

  it('announces nothing when no billed charge was released', async () => {
    const { svc, emitted } = service([]);
    await svc.releaseCharges(
      [{ ...billed({ sourceType: 'trip' }), status: 'unbilled' }] as any,
      {} as any,
    );
    expect(emitted).toEqual([]);
  });
});

describe('M7-3d-c trip edit racing an invoice save', () => {
  it('the invoice save fails BILLABLE_CHARGE_CHANGED after the trip edit re-priced the charge', async () => {
    const seen = new Date('2026-12-01T00:00:00Z');
    const row: any = {
      id: 9,
      sourceType: 'trip',
      sourceId: 7,
      sourceLineIndex: 1,
      status: 'unbilled',
      customerId: 5,
      projectId: null,
      description: 'Mileage 2025-02-03: 120 mi at 0.80/mi',
      costAmount: 96,
      currencyCode: 'USD',
      updatedAt: seen,
    };
    // The invoice drawer read the charge at version `seen` and cost 96.00.
    const dto: any = { customerId: 5, projectId: null };
    pendingBillableLinks.set(dto, {
      charges: [
        {
          id: 9,
          version: versionOf(seen),
          costMilli: 96_000,
          markupPercent: 0,
          markupMilli: 0,
          lineIndex: 1,
          markupLineIndex: null,
        },
      ],
      lineIndexes: [1],
    } as any);
    // The trip edit (description only, same cost) commits first and bumps the version.
    const { svc } = service([row]);
    await svc.syncCharges(
      'trip',
      new Map([
        [
          7,
          {
            sourceType: 'trip',
            sourceId: 7,
            sourceLineIndex: 1,
            customerId: 5,
            projectId: null,
            description: 'Mileage 2025-02-03: 120 mi at 0.80/mi, Site visit',
            costAmount: 96,
            currencyCode: 'USD',
          },
        ],
      ]),
      {} as any,
      [row],
    );
    expect(versionOf(row.updatedAt)).not.toBe(versionOf(seen));
    const sub = new BillableInvoiceLinkSubscriber(
      { charges: () => ({ query: () => chargeQuery([row]) }) } as any,
      (() => ({
        query: () => ({ findById: async () => ({ currencyCode: 'USD' }) }),
      })) as any,
      (() => null) as any,
    );
    await expect(
      sub.onCreating({ saleInvoiceDTO: dto, trx: {} } as any),
    ).rejects.toMatchObject({
      errorType: 'BILLABLE_CHARGE_CHANGED',
      payload: { id: 9 },
    });
  });
});

const chargeQuery = (rows: any[]) => ({
  whereIn: () => ({ orderBy: () => ({ forUpdate: async () => rows }) }),
});
