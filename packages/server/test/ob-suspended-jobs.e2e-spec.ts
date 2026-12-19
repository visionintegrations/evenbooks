// Evenbooks: the jobs of a suspended company wait in a real queue, and run after it is reactivated.
import { getQueueToken } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Knex } from 'knex';
import { LedgerAnalyticsDirtySet } from '@/modules/Analytics/services/LedgerAnalyticsDirtySet.service';
import { DeleteWorkspaceJobService } from '@/modules/EE/Workspaces/commands/DeleteWorkspaceJob.service';
import { DeleteWorkspaceQueue } from '@/modules/EE/Workspaces/Workspaces.types';
import { TenantAwareWorker } from '@/modules/ob/TenantSuspension/jobs/TenantAwareWorker';
import { UNNAMED_FAILS_AFTER_MS } from '@/modules/ob/TenantSuspension/jobs/TenantJobGate.service';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { app, authenticatedUserId } from './init-app-test';

/**
 * The queue and the company are this suite's own. A job in a queue of the app
 * can be taken by any other server on the same Redis, where nothing is mocked,
 * and the other suites share the test company.
 */
describe('Evenbooks jobs of a suspended company (e2e)', () => {
  const organizationId = `jobs-${Date.now()}`;
  const run = jest.fn(async (_job: Job) => 'done');
  let knex: Knex;
  let tenantId: number;
  let queue: Queue;
  let worker: TenantAwareWorker;

  const reactivate = () =>
    knex('ob_tenant_suspensions').where({ tenantId }).del();
  const suspend = () =>
    knex('ob_tenant_suspensions').insert({
      tenantId,
      suspendedBy: authenticatedUserId,
      suspendedAt: new Date(),
      reason: 'Test',
    });
  /** The job, once it is in the state and was started this many times. */
  const reaches = async (id: string, state: string, started: number) => {
    for (let i = 0; i < 100; i++) {
      const job = (await queue.getJob(id)) as Job;
      if ((await job.getState()) === state && job.attemptsStarted >= started) {
        return job;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Job ${id} is not ${state} after ${started} starts`);
  };

  beforeAll(async () => {
    knex = app.get<Knex>(SystemKnexConnection, { strict: false });
    [tenantId] = await knex('tenants').insert({ organizationId });
    const { connection } = app.get<Queue>(getQueueToken(DeleteWorkspaceQueue), {
      strict: false,
    }).opts;
    const name = `ob-test-${organizationId}`;
    queue = new Queue(name, { connection });
    // The same worker class as every processor of the app, with its gate.
    worker = new TenantAwareWorker(name, run, { connection });
    await worker.waitUntilReady();
  });
  beforeEach(() => run.mockClear());
  afterEach(async () => {
    jest.restoreAllMocks();
    await reactivate();
  });
  afterAll(async () => {
    await worker?.close();
    await queue?.obliterate({ force: true });
    await queue?.close();
    await knex('tenants').where({ id: tenantId }).del();
  });

  it('does not run it while suspended, and uses up no attempts', async () => {
    await suspend();
    const { id } = await queue.add('x', { organizationId }, { attempts: 2 });
    const CHECKS = 12;
    for (let n = 1; n <= CHECKS; n++) {
      const job = await reaches(id!, 'delayed', n);
      expect(job.attemptsMade).toBe(0);
      expect(run).not.toHaveBeenCalled();
      if (n === CHECKS) await reactivate();
      await job.promote();
    }
    const done = await reaches(id!, 'completed', CHECKS + 1);
    expect(done.attemptsStarted).toBe(CHECKS + 1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('waits when the suspension cannot be read', async () => {
    const read = jest
      .spyOn(TenantSuspensionService.prototype, 'isOrganizationSuspended')
      .mockRejectedValue(new Error('unavailable'));
    const { id } = await queue.add('x', { organizationId }, { attempts: 2 });
    const job = await reaches(id!, 'delayed', 1);
    expect(job.attemptsMade).toBe(0);
    expect(run).not.toHaveBeenCalled();
    read.mockRestore();
    await job.promote();
    await reaches(id!, 'completed', 2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never runs a job that names no company: it waits, then fails and is kept', async () => {
    const opts = { attempts: 3, removeOnFail: true };
    const fresh = await queue.add('x', {}, opts);
    await reaches(fresh.id!, 'delayed', 1);

    const timestamp = Date.now() - UNNAMED_FAILS_AFTER_MS;
    const old = await queue.add('x', {}, { ...opts, timestamp });
    const failed = await reaches(old.id!, 'failed', 1);
    expect(failed.attemptsStarted).toBe(1);
    expect(failed.failedReason).toMatch(/which company/);
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps a ledger mark that was set again since it was read', async () => {
    const dirty = app.get(LedgerAnalyticsDirtySet, { strict: false });
    const token = async () =>
      (await dirty.list()).find(([id]) => id === organizationId)?.[1];

    await dirty.mark(organizationId);
    const first = await token();
    await dirty.markOrThrow(organizationId);
    const second = await token();
    expect(second).not.toBe(first);

    await dirty.unmark(organizationId, first!);
    expect(await token()).toBe(second);
    await dirty.unmark(organizationId, second!);
    expect(await token()).toBeUndefined();
  });

  it('can be asked to delete one company many times at once, and does it once', async () => {
    // More than the connections in the system pool.
    const REQUESTS = 12;
    const owner = { userId: authenticatedUserId, tenantId };
    // Removed first: the suite runs a failed test again.
    await knex('user_tenants').where(owner).del();
    await knex('tenants').where({ id: tenantId }).update({ isDeleting: false });
    await knex('user_tenants').insert({ ...owner, role: 'owner' });
    // All of them are past the checks before any of them takes the lock.
    let waiting = 0;
    let open = () => {};
    const allWait = new Promise<void>((resolve) => (open = resolve));
    const emitAsync = async () => {
      if (++waiting === REQUESTS) open();
      await allWait;
    };
    // Not the queue of the app: its worker would delete the company.
    const add = jest.fn(async () => ({ id: '1' }));
    const service = app.get(DeleteWorkspaceJobService, { strict: false });
    const asked = Object.assign(Object.create(service), {
      deleteWorkspaceQueue: { add },
      eventEmitter: { emitAsync },
    }) as DeleteWorkspaceJobService;

    const answers = await Promise.allSettled(
      Array.from({ length: REQUESTS }, () =>
        asked.initiateDelete(authenticatedUserId!, organizationId),
      ),
    );
    const refused = answers.filter((answer) => answer.status === 'rejected');
    expect(refused).toHaveLength(REQUESTS - 1);
    for (const { reason } of refused) {
      expect(reason).toMatchObject({ errorType: 'WORKSPACE_DELETING' });
    }
    expect(add).toHaveBeenCalledTimes(1);
  });
});
