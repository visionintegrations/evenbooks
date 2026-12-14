import { ForbiddenException } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { BUDGET_ERRORS } from './budgetMath';
import { ObBudgetsService } from './ObBudgets.service';

// Evenbooks M7.4c: transaction boundaries of the budget service (copy is
// atomic; grid saves derive the subdivision from settings read under the lock)
// and the pre-fill's "Not specified" total. Collaborators are stubbed.

const TRX = { trx: true } as any;
const budget = {
  id: 1,
  name: 'B',
  fromDate: '2026-01-01',
  toDate: '2026-12-31',
};
const settingsOf = (subdivideBy: string) => ({
  id: 11,
  budgetId: 1,
  interval: 'month',
  subdivideBy,
  fiscalYear: 2026,
});
const canAll = { can: () => true };
const canNothing = { can: () => false };

const makeService = () => {
  const svc = Object.create(ObBudgetsService.prototype) as any;
  const log: string[] = [];
  svc.uow = {
    withTransaction: jest.fn(async (work: any, trx?: any) => work(trx ?? TRX)),
  };
  svc.lock = jest.fn(async (_trx: any, id: number) => {
    log.push(`lock:${id}`);
  });
  svc.insertLines = jest.fn(async () => undefined);
  svc.syncEntries = jest.fn(async () => undefined);
  const chain: any = {
    where: () => chain,
    whereIn: () => chain,
    delete: async () => 0,
    then: (resolve: any) => resolve([]),
  };
  svc.lineModel = () => ({ query: () => chain });
  return { svc, log };
};

describe('ObBudgetsService.saveGrid', () => {
  const cells = [{ accountId: 5, period: '2026-01-01', amount: '10' }];

  it('derives the subdivision from settings re-read after the lock', async () => {
    const { svc, log } = makeService();
    // Outside the lock the budget looks unsubdivided; under the lock it is by class.
    svc.load = jest.fn(async (_id: number, trx?: any) => {
      log.push(trx ? 'load:trx' : 'load');
      return { budget, settings: settingsOf(trx ? 'class' : 'none') };
    });
    svc.subdivisions = jest.fn(async () => [{ id: 7, name: 'East' }]);
    svc.pnlAccounts = jest.fn(async () => new Map([[5, {}]]));

    const err = await svc
      .saveGrid(1, { subdivisionId: null, cells }, canAll)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).errorType).toBe(
      BUDGET_ERRORS.BUDGET_SUBDIVISION_INVALID,
    );
    expect(log.indexOf('lock:1')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('load:trx')).toBeGreaterThan(log.indexOf('lock:1'));
  });

  it('checks the customer gate against settings read under the lock', async () => {
    const { svc } = makeService();
    svc.load = jest.fn(async (_id: number, trx?: any) => ({
      budget,
      settings: settingsOf(trx ? 'customer' : 'none'),
    }));
    svc.subdivisions = jest.fn(async () => [{ id: 7, name: 'Acme' }]);
    svc.pnlAccounts = jest.fn(async () => new Map([[5, {}]]));
    await expect(
      svc.saveGrid(1, { subdivisionId: 7, cells }, canNothing),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('stores the lines under the subdivision resolved in the transaction', async () => {
    const { svc } = makeService();
    svc.load = jest.fn(async () => ({ budget, settings: settingsOf('class') }));
    svc.subdivisions = jest.fn(async () => [{ id: 7, name: 'East' }]);
    svc.pnlAccounts = jest.fn(async () => new Map([[5, {}]]));
    svc.grid = jest.fn(async () => ({ ok: true }));
    await svc.saveGrid(1, { subdivisionId: 7, cells }, canAll);
    const [trx, id, lines] = svc.insertLines.mock.calls[0];
    expect(trx).toBe(TRX);
    expect(id).toBe(1);
    expect(lines.every((l: any) => l.subdivisionId === 7)).toBe(true);
  });
});

describe('ObBudgetsService.copy', () => {
  it('creates the header and settings and copies the lines in one transaction', async () => {
    const { svc, log } = makeService();
    svc.load = jest.fn(async (_id: number, trx?: any) => {
      log.push(trx ? 'load:trx' : 'load');
      return { budget, settings: settingsOf('none') };
    });
    svc.create = jest.fn(async () => ({ budget: { id: 99 } }));
    svc.get = jest.fn(async (id: number) => ({ budget: { id } }));
    const sourceLines = [
      { accountId: 5, month: '2026-03-01', subdivisionId: 0, amount: '12.50' },
    ];
    const chain: any = { where: () => Promise.resolve(sourceLines) };
    svc.lineModel = () => ({ query: () => chain });

    const out = await svc.copy(1, { name: 'Copy', fiscalYear: 2027 }, canAll);

    expect(out).toEqual({ budget: { id: 99 } });
    expect(svc.uow.withTransaction).toHaveBeenCalledTimes(1);
    expect(svc.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Copy', fiscalYear: 2027 }),
      canAll,
      TRX,
    );
    expect(svc.insertLines).toHaveBeenCalledWith(TRX, 99, [
      expect.objectContaining({ accountId: 5, month: '2027-03-01' }),
    ]);
    expect(svc.syncEntries).toHaveBeenCalledWith(TRX, 99);
    // The source is locked, then its settings are read under the lock.
    expect(log.indexOf('load:trx')).toBeGreaterThan(log.indexOf('lock:1'));
  });

  it('leaves nothing behind when copying the lines fails', async () => {
    const { svc } = makeService();
    let committed = false;
    svc.uow.withTransaction = jest.fn(async (work: any) => {
      const result = await work(TRX);
      committed = true;
      return result;
    });
    svc.load = jest.fn(async () => ({ budget, settings: settingsOf('none') }));
    svc.create = jest.fn(async () => ({ budget: { id: 99 } }));
    const chain: any = {
      where: () =>
        Promise.resolve([
          { accountId: 5, month: '2026-03-01', subdivisionId: 0, amount: '1' },
        ]),
    };
    svc.lineModel = () => ({ query: () => chain });
    svc.insertLines = jest.fn(async () => {
      throw new Error('disk full');
    });
    await expect(svc.copy(1, { name: 'Copy' }, canAll)).rejects.toThrow(
      'disk full',
    );
    expect(committed).toBe(false);
    expect(svc.create).toHaveBeenCalledWith(expect.anything(), canAll, TRX);
  });
});

describe('ObBudgetsService.create', () => {
  it('runs inside a caller transaction when one is given', async () => {
    const { svc } = makeService();
    svc.reader = { fiscalStartMonth: jest.fn(async () => 1) };
    svc.dimensions = { getDimensionCategoryId: jest.fn() };
    const inserts: any[] = [];
    const model = (row: any) => ({
      query: (trx: any) => ({
        insert: async (r: any) => {
          inserts.push({ trx, r });
          return { id: row };
        },
      }),
    });
    svc.budgetModel = () => model(42);
    svc.settingModel = () => model(43);
    svc.get = jest.fn(async (id: number, trx?: any) => ({ id, trx }));
    const out = await svc.create(
      { name: 'N', fiscalYear: 2026, interval: 'month', subdivideBy: 'none' },
      canAll,
      TRX,
    );
    expect(svc.uow.withTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      TRX,
    );
    expect(inserts.every((i) => i.trx === TRX)).toBe(true);
    expect(out).toEqual({ id: 42, trx: TRX, unassignedTotal: 0 });
  });
});

describe('ObBudgetsService.prefillLines', () => {
  const row = (accountId: number, date: string, debit: bigint, credit = 0n) =>
    ({ accountId, date, debit, credit }) as any;

  const setup = (parts: any[]) => {
    const { svc } = makeService();
    svc.reader = { fiscalStartMonth: jest.fn(async () => 1) };
    svc.basisService = { resolve: jest.fn(async () => 'accrual') };
    svc.pnlAccounts = jest.fn(
      async () =>
        new Map<number, any>([
          [5, { id: 5, normal: 'debit' }],
          [6, { id: 6, normal: 'credit' }],
        ]),
    );
    svc.actualsBySubdivision = jest.fn(async () => parts);
    return svc;
  };

  it('reports the Not specified actuals a subdivided pre-fill leaves out', async () => {
    const svc = setup([
      { key: 7, rows: [row(5, '2025-02-10', 100_000n)] },
      {
        key: 0,
        rows: [
          row(5, '2025-02-11', 40_000n),
          row(5, '2025-03-11', 2_500n),
          row(6, '2025-04-01', 0n, 30_000n),
        ],
      },
    ]);
    const out = await svc.prefillLines({
      fiscalYear: 2026,
      sourceYear: 2025,
      subdivideBy: 'class',
    });
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({
      subdivisionId: 7,
      month: '2026-02-01',
    });
    // 42.50 expense + 30.00 income had no class.
    expect(out.unassignedTotal).toBe(72_500n);
  });

  it('leaves nothing out of an unsubdivided pre-fill', async () => {
    const svc = setup([{ key: 0, rows: [row(5, '2025-02-10', 100_000n)] }]);
    const out = await svc.prefillLines({ fiscalYear: 2026, sourceYear: 2025 });
    expect(out.lines).toHaveLength(1);
    expect(out.unassignedTotal).toBe(0n);
  });
});
