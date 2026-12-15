import { buildVoidReversal, isBalanced } from '../Void/VoidLedger';
import {
  AdjustmentCostHeader,
  AdjustmentCostLot,
  buildAdjustmentCostEntries,
} from './InventoryAdjustmentCostGL';

// Worked example of design/m8-p8-inventory-styles.md: "Shelf bracket", average cost 5.00,
// adjustment account "Inventory Shrinkage" (cost of goods sold, debit normal).
const INVENTORY = 11;
const SHRINKAGE = 50;
const ITEM = 7;

const lot = (over: Partial<AdjustmentCostLot> = {}): AdjustmentCostLot => ({
  date: '2026-12-10',
  direction: 'OUT',
  itemId: ITEM,
  cost: 15,
  transactionId: 3,
  transactionType: 'InventoryAdjustment',
  costAccountId: SHRINKAGE,
  createdAt: '2026-12-10 09:00:00',
  item: { inventoryAccountId: INVENTORY },
  ...over,
});

const header = (
  over: Partial<AdjustmentCostHeader> = {},
): AdjustmentCostHeader => ({
  id: 3,
  referenceNo: 'ADJ-1',
  adjustmentAccountId: SHRINKAGE,
  branchId: null,
  userId: 1,
  publishedAt: '2026-12-10 09:00:00',
  ...over,
});

const normals = new Map([
  [INVENTORY, 'debit'],
  [SHRINKAGE, 'debit'],
]);

const build = (
  lots: AdjustmentCostLot[],
  headers: AdjustmentCostHeader[] = [header()],
  voided: number[] = [],
) =>
  buildAdjustmentCostEntries(lots, {
    adjustments: new Map(headers.map((h) => [h.id, h])),
    voidedIds: new Set(voided),
    accountNormals: normals,
    baseCurrency: 'USD',
  });

describe('buildAdjustmentCostEntries (P8 decrease cost)', () => {
  it('posts Dr adjustment account / Cr Inventory Asset at the lot cost, balanced', () => {
    const entries = build([lot()]);

    expect(entries).toHaveLength(2);
    const [dr, cr] = entries;
    expect(dr).toMatchObject({
      accountId: SHRINKAGE,
      debit: 15,
      credit: 0,
      accountNormal: 'debit',
      itemId: ITEM,
    });
    expect(cr).toMatchObject({
      accountId: INVENTORY,
      debit: 0,
      credit: 15,
      accountNormal: 'debit',
      itemId: ITEM,
    });
    expect(isBalanced(entries)).toBe(true);
  });

  it('marks the rows costable, both bases, index group 20, InventoryAdjustment reference', () => {
    for (const e of build([lot()])) {
      expect(e).toMatchObject({
        transactionType: 'InventoryAdjustment',
        transactionId: 3,
        referenceNumber: 'ADJ-1',
        date: '2026-12-10',
        costable: true,
        indexGroup: 20,
        currencyCode: 'USD',
        exchangeRate: 1,
      });
      expect(e.basis ?? null).toBeNull();
    }
  });

  it('uses the adjustment account normal for a credit-normal adjustment account', () => {
    const credit = 60;
    const entries = buildAdjustmentCostEntries(
      [lot({ costAccountId: credit })],
      {
        adjustments: new Map([[3, header({ adjustmentAccountId: credit })]]),
        voidedIds: new Set(),
        accountNormals: new Map([
          [INVENTORY, 'debit'],
          [credit, 'credit'],
        ]),
        baseCurrency: 'USD',
      },
    );
    expect(entries[0]).toMatchObject({
      accountId: credit,
      debit: 15,
      accountNormal: 'credit',
    });
  });

  it('falls back to the adjustment header account when the lot has none', () => {
    const entries = build([lot({ costAccountId: null })]);
    expect(entries[0].accountId).toBe(SHRINKAGE);
  });

  it('skips drafts, voided adjustments, unknown adjustments, increments and zero-cost lots', () => {
    expect(build([lot()], [header({ publishedAt: null })])).toEqual([]);
    expect(build([lot()], [header()], [3])).toEqual([]);
    expect(build([lot({ transactionId: 99 })])).toEqual([]);
    expect(build([lot({ direction: 'IN' })])).toEqual([]);
    expect(build([lot({ cost: 0 })])).toEqual([]);
    expect(build([lot({ transactionType: 'SaleInvoice' })])).toEqual([]);
  });

  it('writes one balanced pair per lot with increasing indexes', () => {
    const entries = build([
      lot({ cost: 15 }),
      lot({ cost: '4.500' as any, itemId: 8 }),
    ]);
    expect(entries).toHaveLength(4);
    expect(entries.map((e) => e.index)).toEqual([1, 2, 3, 4]);
    expect(entries[2]).toMatchObject({ debit: 4.5, itemId: 8 });
    expect(isBalanced(entries)).toBe(true);
  });

  it('A1 void reverses the rows on the original date and keeps them costable', () => {
    const entries = build([lot()]);
    const rows = entries.map((e, i) => ({
      ...e,
      id: i + 1,
      referenceType: e.transactionType,
      referenceId: e.transactionId,
      account: { accountNormal: e.accountNormal },
    }));
    const reversal = buildVoidReversal(rows as any);

    expect(reversal).toHaveLength(2);
    expect(reversal[0]).toMatchObject({
      accountId: SHRINKAGE,
      debit: 0,
      credit: 15,
      date: '2026-12-10',
      costable: true,
    });
    expect(reversal[1]).toMatchObject({
      accountId: INVENTORY,
      debit: 15,
      credit: 0,
      costable: true,
    });
    expect(isBalanced([...entries, ...reversal])).toBe(true);
  });
});

/**
 * The cost job contract (InventoryCostGLStorage + onCostLotsGLEntriesWrite): before every write the
 * engine deletes each costable row dated on or after the starting date, then subscribers write again.
 * A rerun must leave exactly one copy of the decrease rows.
 */
describe('cost job rerun (P8)', () => {
  type Row = ReturnType<typeof build>[number];

  const run = (
    store: Row[],
    startingDate: string,
    lots: AdjustmentCostLot[],
  ) => {
    const kept = store.filter(
      (r) => !(r.costable && String(r.date) >= startingDate),
    );
    const written = build(lots.filter((l) => l.date >= startingDate));
    return [...kept, ...written];
  };

  it('does not double-post when the job reruns from the same or an earlier date', () => {
    const lots = [lot()];
    let store: Row[] = [];
    store = run(store, '2026-12-10', lots);
    store = run(store, '2026-12-10', lots);
    store = run(store, '2026-12-01', lots);

    expect(store).toHaveLength(2);
    const credit = store
      .filter((r) => r.accountId === INVENTORY)
      .reduce((s, r) => s + r.credit, 0);
    expect(credit).toBe(15);
  });

  it('drops the rows once the voided adjustment lot is gone after the rerun', () => {
    let store: Row[] = run([], '2026-12-10', [lot()]);
    store = run(store, '2026-12-10', []);
    expect(store).toEqual([]);
  });
});
