import { BullExplorer } from '@nestjs/bullmq/dist/bull.explorer';
import { DelayedError, UnrecoverableError, Worker } from 'bullmq';
import { LedgerReconcileProcessor } from '@/modules/Analytics/jobs/LedgerReconcile.processor';
import { LedgerSyncProcessor } from '@/modules/Analytics/jobs/LedgerSync.processor';
import { IdempotencyCleanupProcessor } from '@/modules/Idempotency/IdempotencyCleanup.processor';
import { TenantSuspensionService } from '../TenantSuspension.service';
import { behindGate, TenantAwareWorker } from './TenantAwareWorker';
import {
  SUSPENDED_RECHECK_MS,
  TenantJobGate,
  UNNAMED_FAILS_AFTER_MS,
  UNREADABLE_RECHECK_MS,
} from './TenantJobGate.service';
import { PLAID_QUEUE } from './tenantJobs';

const NOW = 1_000_000_000;

const build = ({
  suspended = async () => true,
  item = { tenantId: 7 } as { tenantId: number } | undefined,
}: { suspended?: () => Promise<boolean>; item?: any } = {}) => {
  const suspensions = {
    isOrganizationSuspended: jest.fn(suspended),
    findSuspendedIds: jest.fn(async (ids: number[]) =>
      (await suspended()) ? new Set(ids) : new Set(),
    ),
  };
  const plaid = { query: () => ({ findOne: async () => item }) };
  const gate = new TenantJobGate(suspensions as any, plaid as any);
  const run = jest.fn(async () => 'done');
  const job = {
    id: '1',
    queueName: 'any-new-queue',
    name: 'x',
    data: { organizationId: 'org-1' } as any,
    opts: { removeOnFail: true } as any,
    timestamp: NOW,
    moveToDelayed: jest.fn(async () => undefined),
  };
  const work = () => behindGate(gate, run)(job as any, 'token');
  return { suspensions, gate, run, job, work };
};

describe('the jobs of a suspended company', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  it('every worker of the app asks the gate', () => {
    expect((BullExplorer as any)._workerClass).toBe(TenantAwareWorker);
    const { gate } = build();
    expect(TenantAwareWorker.gate).toBe(gate);
    TenantAwareWorker.gate = null;
    expect(() => new TenantAwareWorker('q', async () => 1)).toThrow('no gate');
  });

  it('run when the company is not suspended', async () => {
    const { work, job } = build({ suspended: async () => false });
    await expect(work()).resolves.toBe('done');
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it('are delayed, not run', async () => {
    const { work, job, run } = build();
    await expect(work()).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledWith(
      NOW + SUSPENDED_RECHECK_MS,
      'token',
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('wait when the suspension cannot be read', async () => {
    const { work, job, run } = build({
      suspended: async () => {
        throw new Error('down');
      },
    });
    await expect(work()).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledWith(
      NOW + UNREADABLE_RECHECK_MS,
      'token',
    );
    expect(run).not.toHaveBeenCalled();
  });

  it.each(['any-new-queue', PLAID_QUEUE])(
    'of %s wait for an hour, then fail and are kept, when they name no company',
    async (queueName) => {
      const { work, job, run } = build({ suspended: async () => false });
      Object.assign(job, { queueName, data: {} });
      job.timestamp = NOW - UNNAMED_FAILS_AFTER_MS + 1;
      await expect(work()).rejects.toBeInstanceOf(DelayedError);
      expect(job.moveToDelayed).toHaveBeenCalledTimes(1);

      job.timestamp = NOW - UNNAMED_FAILS_AFTER_MS;
      await expect(work()).rejects.toBeInstanceOf(UnrecoverableError);
      expect(job.opts.removeOnFail).toBe(false);
      expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it('do not fail when they cannot be delayed', async () => {
    const { work, job, run } = build();
    job.moveToDelayed.mockRejectedValue(new Error('redis'));
    await expect(work()).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledTimes(3);
    expect(run).not.toHaveBeenCalled();
  });

  it('are found by the bank connection for Plaid', async () => {
    const { work, job, suspensions } = build();
    Object.assign(job, { queueName: PLAID_QUEUE, data: { plaidItemId: 'p' } });
    await expect(work()).rejects.toBeInstanceOf(DelayedError);
    expect(suspensions.findSuspendedIds).toHaveBeenCalledWith([7]);
  });

  it('are neither completed nor failed by the BullMQ worker', async () => {
    const { gate, job, run } = build();
    const moves = { moveToCompleted: jest.fn(), moveToFailed: jest.fn() };
    Object.assign(job, { opts: {} }, moves);
    const worker = {
      opts: {},
      connection: {},
      emit: jest.fn(),
      trace: (_k: any, _o: any, _d: any, cb: any) => cb(),
      callProcessJob: behindGate(gate, run),
    };
    await Worker.prototype.processJob.call(
      worker as any,
      job as any,
      'token',
      () => true,
      new Set(),
    );
    expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
    expect(moves.moveToCompleted).not.toHaveBeenCalled();
    expect(moves.moveToFailed).not.toHaveBeenCalled();
  });
});

describe('scheduled work over all companies', () => {
  it('lists the companies without the suspended ones', async () => {
    const service = new TenantSuspensionService({} as any, {} as any);
    jest
      .spyOn(service, 'findSuspendedIds')
      .mockResolvedValueOnce(new Set([2]))
      .mockRejectedValueOnce(new Error('down'));
    const all = [{ id: 1 }, { id: 2 }];
    await expect(service.withoutSuspended(all)).resolves.toEqual([{ id: 1 }]);
    await expect(service.withoutSuspended(all)).rejects.toThrow('down');
  });

  // org-1 is open, org-2 is suspended, org-3 can't be read.
  const suspensions = {
    isOrganizationSuspended: async (id: string) => {
      if (id === 'org-3') throw new Error('down');
      return id === 'org-2';
    },
  };
  const ORGS = ['org-1', 'org-2', 'org-3'];
  const tenants = (exists: (id: string) => Promise<boolean>) =>
    ({
      query: () => ({
        select: () => ({
          findOne: async ({ organizationId }: { organizationId: string }) =>
            (await exists(organizationId)) ? { id: 1 } : undefined,
        }),
      }),
    }) as any;
  const allExist = tenants(async () => true);

  it('rebuilds the ledger of open companies and keeps the others marked', async () => {
    const sync = { rebuildOrganization: jest.fn() };
    const dirty = {
      list: async () => ORGS.map((id) => [id, `token-${id}`]),
      unmark: jest.fn(),
      mark: jest.fn(),
    };
    const processor = new LedgerReconcileProcessor(
      sync as any,
      {} as any,
      dirty as any,
      { isEnabled: () => true } as any,
      suspensions as any,
      allExist,
    );
    await processor.process({ data: {} } as any);
    expect(sync.rebuildOrganization.mock.calls).toEqual([['org-1']]);
    expect(dirty.unmark.mock.calls).toEqual([['org-1', 'token-org-1']]);

    // Not rebuilt after all: it stays marked.
    (processor as any).logger = { log: jest.fn(), warn: jest.fn() };
    sync.rebuildOrganization.mockRejectedValueOnce(new Error('down'));
    await processor.process({ data: {} } as any);
    expect(dirty.unmark).toHaveBeenCalledTimes(1);
    sync.rebuildOrganization.mockClear();

    const rows = ORGS.map((organizationId) => ({ organizationId }));
    const knex = Object.assign(
      () => ({ whereNotNull: () => ({ select: async () => rows }) }),
      { destroy: jest.fn() },
    );
    (processor as any).initSystemKnex = () => knex;
    await processor.process({ data: { all: true } } as any);
    expect(sync.rebuildOrganization).toHaveBeenCalledTimes(1);
    expect(dirty.mark.mock.calls).toEqual([['org-2'], ['org-3']]);
  });

  /** The marks as Redis keeps them: every mark has a new token. */
  const marks = () => {
    const marked = new Map<string, string>();
    let tokens = 0;
    const mark = async (id: string) => void marked.set(id, `${++tokens}`);
    const dirty = {
      list: async () => [...marked],
      mark,
      markOrThrow: jest.fn(mark),
      unmark: async (id: string, token: string) => {
        if (marked.get(id) === token) marked.delete(id);
      },
    };
    return { marked, dirty };
  };

  it('rebuilds again when a sync job was dropped during the rebuild', async () => {
    const { marked, dirty } = marks();
    let suspended = false;
    const schema = { isEnabled: () => true } as any;
    const status = { isOrganizationSuspended: async () => suspended } as any;
    const syncJob = new LedgerSyncProcessor(
      {} as any,
      {} as any,
      dirty as any,
      schema,
      status,
    );
    // Suspended and reactivated while the first rebuild reads the books.
    const rebuildOrganization = jest.fn().mockImplementationOnce(async () => {
      suspended = true;
      await syncJob.process({
        data: { organizationId: 'org', deltas: [], accountIds: [] },
      } as any);
      suspended = false;
    });
    const reconcileJob = new LedgerReconcileProcessor(
      { rebuildOrganization } as any,
      {} as any,
      dirty as any,
      schema,
      status,
      allExist,
    );
    await dirty.mark('org');
    await reconcileJob.process({ data: {} } as any);
    expect([...marked.keys()]).toEqual(['org']);
    await reconcileJob.process({ data: {} } as any);
    expect([...marked.keys()]).toEqual([]);
    expect(rebuildOrganization).toHaveBeenCalledTimes(2);
  });

  it('forgets the mark of a deleted company, but not when that is unknown', async () => {
    const { marked, dirty } = marks();
    for (const id of ['deleted', 'unreadable']) await dirty.mark(id);
    const sync = {
      rebuildOrganization: jest.fn().mockRejectedValue(new Error('no books')),
    };
    const processor = new LedgerReconcileProcessor(
      sync as any,
      {} as any,
      dirty as any,
      { isEnabled: () => true } as any,
      { isOrganizationSuspended: async () => false } as any,
      tenants(async (id) => {
        if (id === 'unreadable') throw new Error('down');
        return false;
      }),
    );
    (processor as any).logger = { log: jest.fn(), warn: jest.fn() };
    await processor.process({ data: {} } as any);
    expect([...marked.keys()]).toEqual(['unreadable']);
    expect(sync.rebuildOrganization.mock.calls).toEqual([['unreadable']]);
  });

  it('counts the ledger of a suspended company once: by the rebuild', async () => {
    const BOOKS = 100;
    const ledger = new Map<string, number>();
    const { marked, dirty } = marks();
    let suspended = true;
    const add = async (id: string, deltas: { debit: number }[]) => {
      const sum = deltas.reduce((total, { debit }) => total + debit, 0);
      ledger.set(id, (ledger.get(id) ?? 0) + sum);
    };
    const sync = {
      insertLedgerDeltas: jest.fn(add),
      rebuildOrganization: async (id: string) => void ledger.set(id, BOOKS),
    };
    const schema = { isEnabled: () => true } as any;
    const status = { isOrganizationSuspended: async () => suspended } as any;
    const syncJob = new LedgerSyncProcessor(
      sync as any,
      {} as any,
      dirty as any,
      schema,
      status,
    );
    const reconcileJob = new LedgerReconcileProcessor(
      sync as any,
      {} as any,
      dirty as any,
      schema,
      status,
      allExist,
    );
    const post = (debit: number) =>
      syncJob.process({
        data: { organizationId: 'org', deltas: [{ debit }], accountIds: [] },
      } as any);

    // Its amounts are in the books already.
    await post(BOOKS);
    expect(sync.insertLedgerDeltas).not.toHaveBeenCalled();
    await reconcileJob.process({ data: {} } as any);
    expect([ledger.size, [...marked.keys()]]).toEqual([0, ['org']]);

    // A new amount after the reactivation does not take the mark away.
    suspended = false;
    await post(0);
    expect([...marked.keys()]).toEqual(['org']);
    await reconcileJob.process({ data: {} } as any);
    expect([ledger.get('org'), marked.size]).toEqual([BOOKS, 0]);

    // The job is not lost quietly when the company can't be marked.
    suspended = true;
    dirty.markOrThrow.mockRejectedValueOnce(new Error('redis'));
    await expect(post(1)).rejects.toThrow('redis');
  });

  it('cleans up open companies only', async () => {
    const query: any = {};
    for (const key of ['select', 'whereNotNull']) query[key] = () => query;
    query.where = async () =>
      ORGS.map((organizationId) => ({ organizationId }));
    const createTenantKnex = jest.fn((_organizationId: string) => ({
      raw: async () => [{ affectedRows: 0 }],
      destroy: jest.fn(),
    }));
    const processor = new IdempotencyCleanupProcessor(
      {} as any,
      { query: () => query } as any,
      { createTenantKnex } as any,
      suspensions as any,
    );
    (processor as any).logger = { error: jest.fn() };
    await processor.process();
    expect(createTenantKnex.mock.calls).toEqual([['org-1']]);
  });
});
