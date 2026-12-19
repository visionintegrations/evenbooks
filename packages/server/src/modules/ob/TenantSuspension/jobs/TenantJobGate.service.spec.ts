import { BullExplorer } from '@nestjs/bullmq/dist/bull.explorer';
import { DelayedError, Worker } from 'bullmq';
import { LedgerReconcileProcessor } from '@/modules/Analytics/jobs/LedgerReconcile.processor';
import { IdempotencyCleanupProcessor } from '@/modules/Idempotency/IdempotencyCleanup.processor';
import { TenantSuspensionService } from '../TenantSuspension.service';
import { behindGate, TenantAwareWorker } from './TenantAwareWorker';
import {
  SUSPENDED_RECHECK_MS,
  TenantJobGate,
  UNREADABLE_RECHECK_MS,
} from './TenantJobGate.service';
import { PLAID_QUEUE } from './tenantJobs';

const NOW = 1_000_000;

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

  it('wait when the suspension or the company cannot be read', async () => {
    const unreadable = build({
      suspended: async () => {
        throw new Error('down');
      },
    });
    const unnamed = build();
    unnamed.job.data = {};
    for (const { work, job, run } of [unreadable, unnamed]) {
      await expect(work()).rejects.toBeInstanceOf(DelayedError);
      expect(job.moveToDelayed).toHaveBeenCalledWith(
        NOW + UNREADABLE_RECHECK_MS,
        'token',
      );
      expect(run).not.toHaveBeenCalled();
    }
  });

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

  it('rebuilds the ledger of open companies and keeps the others marked', async () => {
    const sync = { rebuildOrganization: jest.fn() };
    const dirty = {
      list: async () => ORGS,
      unmark: jest.fn(),
      mark: jest.fn(),
    };
    const processor = new LedgerReconcileProcessor(
      sync as any,
      {} as any,
      dirty as any,
      { isEnabled: () => true } as any,
      suspensions as any,
    );
    await processor.process({ data: {} } as any);
    expect(sync.rebuildOrganization.mock.calls).toEqual([['org-1']]);
    expect(dirty.unmark.mock.calls).toEqual([['org-1']]);

    const rows = ORGS.map((organizationId) => ({ organizationId }));
    const knex = Object.assign(
      () => ({ whereNotNull: () => ({ select: async () => rows }) }),
      { destroy: jest.fn() },
    );
    (processor as any).initSystemKnex = () => knex;
    await processor.process({ data: { all: true } } as any);
    expect(sync.rebuildOrganization).toHaveBeenCalledTimes(2);
    expect(dirty.mark.mock.calls).toEqual([['org-2'], ['org-3']]);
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
