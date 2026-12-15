import { InventoryCostGLStorage } from '@/modules/InventoryCost/commands/InventoryCostGLStorage.service';
import { InventoryAdjustmentCostGLEntries } from './InventoryAdjustmentCostGLEntries.service';

// Worked example of design/m8-p8-inventory-styles.md: "Shelf bracket", average cost 5.00,
// adjustment account "Inventory Shrinkage" (cost of goods sold, debit normal).
const INVENTORY = 11;
const SHRINKAGE = 50;
const ITEM = 7;

type Call = [string, ...any[]];

/** A chainable, thenable query builder that records its calls; rows are resolved when awaited. */
function chain(rows: (calls: Call[]) => any[]) {
  const calls: Call[] = [];
  const q: any = { calls };
  for (const m of [
    'where',
    'whereIn',
    'modify',
    'orderBy',
    'withGraphFetched',
    'select',
  ]) {
    q[m] = jest.fn((...args: any[]) => {
      calls.push([m, ...args]);
      return q;
    });
  }
  q.then = (res: any, rej: any) =>
    Promise.resolve()
      .then(() => rows(calls))
      .then(res, rej);
  return q;
}

/** The starting date given to `modify('filterDateRange', date)`, as YYYY-MM-DD. */
const startingDateOf = (calls: Call[]) => {
  const c = calls.find((x) => x[0] === 'modify' && x[1] === 'filterDateRange');
  return c ? new Date(c[2]).toISOString().slice(0, 10) : null;
};

const lot = (over: Record<string, any> = {}) => ({
  id: 1,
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

const header = (over: Record<string, any> = {}) => ({
  id: 3,
  referenceNo: 'ADJ-1',
  adjustmentAccountId: SHRINKAGE,
  branchId: null,
  userId: 1,
  publishedAt: '2026-12-10 09:00:00',
  ...over,
});

interface Fixture {
  lots?: any[];
  headers?: any[];
  voided?: number[];
}

function setup(fx: Fixture = {}) {
  const state = {
    lots: fx.lots ?? [lot()],
    headers: fx.headers ?? [header()],
    voided: fx.voided ?? [],
  };
  const queries: { lots: any[]; headers: any[]; voids: any[] } = {
    lots: [],
    headers: [],
    voids: [],
  };
  const queryTrx: any[] = [];

  const costLotModel = () => ({
    query: jest.fn((trx?: any) => {
      queryTrx.push(['lots', trx]);
      const q = chain((calls) => {
        // Honour the date filter and the where() filters like the database would.
        const from = startingDateOf(calls);
        return state.lots.filter(
          (l) =>
            (!from || String(l.date) >= from) &&
            calls
              .filter((c) => c[0] === 'where')
              .every((c) =>
                c.length === 3
                  ? String(l[camel(c[1])]) === String(c[2])
                  : c[2] === '>'
                    ? Number(l[camel(c[1])]) > Number(c[3])
                    : true,
              ),
        );
      });
      queries.lots.push(q);
      return q;
    }),
  });
  const adjustmentModel = () => ({
    query: jest.fn((trx?: any) => {
      queryTrx.push(['headers', trx]);
      const q = chain((calls) => {
        const ids = calls.find((c) => c[0] === 'whereIn')?.[2] ?? [];
        return state.headers.filter((h) => ids.includes(h.id));
      });
      queries.headers.push(q);
      return q;
    }),
  });
  const accountModel = () => ({
    query: jest.fn(() =>
      chain(() => [
        { id: INVENTORY, accountNormal: 'debit' },
        { id: SHRINKAGE, accountNormal: 'debit' },
      ]),
    ),
  });
  const knexTable = jest.fn((table: string) => {
    const q = chain((calls) => {
      const ids = calls.find((c) => c[0] === 'whereIn')?.[2] ?? [];
      return state.voided
        .filter((id) => ids.includes(id))
        .map((documentId) => ({ documentId }));
    });
    queries.voids.push({ table, q });
    return q;
  });
  const trx: any = knexTable;
  const ledgerStorage = { commit: jest.fn(async (..._args: any[]) => {}) };
  const tenancyContext = {
    getTenantMetadata: jest.fn(async () => ({ baseCurrency: 'USD' })),
  };
  const service = new InventoryAdjustmentCostGLEntries(
    ledgerStorage as any,
    tenancyContext as any,
    costLotModel as any,
    adjustmentModel as any,
    accountModel as any,
    (() => knexTable) as any,
  );
  return { service, ledgerStorage, queries, queryTrx, trx, state };
}

const camel = (s: string) => s.replace(/_([a-z])/g, (_m, c) => c.toUpperCase());

const committedEntries = (ledgerStorage: { commit: jest.Mock }) =>
  ledgerStorage.commit.mock.calls.flatMap((c: any[]) => c[0].entries);

describe('InventoryAdjustmentCostGLEntries.writeAdjustmentCostEntries (P8)', () => {
  it('reads OUT adjustment lots with a cost from the starting date, inside the job transaction', async () => {
    const { service, queries, queryTrx, trx } = setup();
    await service.writeAdjustmentCostEntries(new Date('2026-12-01'), trx);

    const calls = queries.lots[0].calls;
    expect(calls).toEqual(
      expect.arrayContaining([
        ['where', 'direction', 'OUT'],
        ['where', 'transaction_type', 'InventoryAdjustment'],
        ['where', 'cost', '>', 0],
        ['withGraphFetched', 'item'],
      ]),
    );
    expect(startingDateOf(calls)).toBe('2026-12-01');
    expect(queryTrx).toEqual([
      ['lots', trx],
      ['headers', trx],
    ]);
    // The voids lookup runs on the job transaction too.
    expect(queries.voids[0].table).toBe('obDocumentVoids');
    expect(queries.voids[0].q.calls).toEqual(
      expect.arrayContaining([
        ['where', 'documentType', 'InventoryAdjustment'],
        ['whereIn', 'documentId', [3]],
      ]),
    );
  });

  it('commits one balanced Dr adjustment / Cr inventory pair with the job transaction', async () => {
    const { service, ledgerStorage, trx } = setup();
    await service.writeAdjustmentCostEntries(new Date('2026-12-01'), trx);

    expect(ledgerStorage.commit).toHaveBeenCalledTimes(1);
    expect(ledgerStorage.commit.mock.calls[0][1]).toBe(trx);
    const entries = committedEntries(ledgerStorage);
    expect(entries).toEqual([
      expect.objectContaining({
        accountId: SHRINKAGE,
        debit: 15,
        credit: 0,
        costable: true,
        basis: null,
        currencyCode: 'USD',
        transactionType: 'InventoryAdjustment',
        transactionId: 3,
      }),
      expect.objectContaining({ accountId: INVENTORY, debit: 0, credit: 15 }),
    ]);
  });

  it('skips voided adjustments and drafts, and commits nothing when nothing is left', async () => {
    const voided = setup({ voided: [3] });
    await voided.service.writeAdjustmentCostEntries(
      new Date('2026-12-01'),
      voided.trx,
    );
    expect(voided.ledgerStorage.commit).not.toHaveBeenCalled();

    const draft = setup({ headers: [header({ publishedAt: null })] });
    await draft.service.writeAdjustmentCostEntries(
      new Date('2026-12-01'),
      draft.trx,
    );
    expect(draft.ledgerStorage.commit).not.toHaveBeenCalled();
  });

  it('only posts the lots of adjustments that are not voided', async () => {
    const { service, ledgerStorage, trx } = setup({
      lots: [lot(), lot({ id: 2, transactionId: 4, cost: 7 })],
      headers: [header(), header({ id: 4 })],
      voided: [3],
    });
    await service.writeAdjustmentCostEntries(new Date('2026-12-01'), trx);
    const entries = committedEntries(ledgerStorage);
    expect(entries).toHaveLength(2);
    expect(entries.every((e: any) => e.transactionId === 4)).toBe(true);
  });

  it('does nothing when there are no lots (no header or account reads)', async () => {
    const { service, ledgerStorage, queries, trx } = setup({ lots: [] });
    await service.writeAdjustmentCostEntries(new Date('2026-12-01'), trx);
    expect(queries.headers).toHaveLength(0);
    expect(ledgerStorage.commit).not.toHaveBeenCalled();
  });

  it('warns and skips a lot whose item has no inventory account', async () => {
    const { service, ledgerStorage, trx } = setup({
      lots: [lot({ item: { inventoryAccountId: null } })],
    });
    const warn = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
    await service.writeAdjustmentCostEntries(new Date('2026-12-01'), trx);
    expect(ledgerStorage.commit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('inventory'));
  });
});

/**
 * The cost job contract: before every write the engine's InventoryCostGLStorage (real, below) deletes each
 * costable row dated on or after the starting date, then the real P8 writer posts again. A rerun must leave
 * exactly one copy of the decrease rows.
 */
describe('cost job rerun with the real writer (P8)', () => {
  function rerunHarness(fx: Fixture) {
    const base = setup(fx);
    let nextId = 1;
    const store: any[] = [];
    // One fake ledger store shared by the engine's revert step and the P8 writer.
    const ledgerStorage = {
      commit: jest.fn(async (ledger: any) => {
        for (const e of ledger.entries) {
          store.push({
            ...e,
            id: nextId++,
            referenceType: e.transactionType,
            referenceId: e.transactionId,
            account: { accountNormal: e.accountNormal },
          });
        }
      }),
      delete: jest.fn(async (ledger: any) => {
        const ids = new Set(ledger.entries.map((e: any) => e.entryId));
        for (let i = store.length - 1; i >= 0; i--) {
          if (ids.has(store[i].id)) store.splice(i, 1);
        }
      }),
    };
    (base.service as any).ledgerStorage = ledgerStorage;
    const accountTransactionModel = () => ({
      query: () =>
        chain((calls) => {
          const from = startingDateOf(calls);
          return store.filter(
            (r) => r.costable && (!from || String(r.date) >= from),
          );
        }),
    });
    const glStorage = new InventoryCostGLStorage(
      ledgerStorage as any,
      accountTransactionModel as any,
    );
    const runJob = async (startingDate: string) => {
      const d = new Date(startingDate);
      await glStorage.revertInventoryCostGLEntries(d, base.trx);
      await base.service.writeAdjustmentCostEntries(d, base.trx);
    };
    return { ...base, store, runJob };
  }

  it('does not double-post when the job reruns from the same or an earlier date', async () => {
    const h = rerunHarness({});
    await h.runJob('2026-12-10');
    await h.runJob('2026-12-10');
    await h.runJob('2026-12-01');

    expect(h.store).toHaveLength(2);
    const credit = h.store
      .filter((r) => r.accountId === INVENTORY)
      .reduce((s, r) => s + r.credit, 0);
    expect(credit).toBe(15);
  });

  it('a rerun from a later date keeps the earlier rows untouched', async () => {
    const h = rerunHarness({});
    await h.runJob('2026-12-01');
    await h.runJob('2026-12-11');
    expect(h.store).toHaveLength(2);
  });

  it('drops the rows once the adjustment is voided and the job reruns', async () => {
    const h = rerunHarness({});
    await h.runJob('2026-12-10');
    expect(h.store).toHaveLength(2);
    h.state.voided.push(3);
    await h.runJob('2026-12-10');
    expect(h.store).toEqual([]);
  });
});
