// Evenbooks: the jobs of a suspended company wait in the real queue, and run after it is reactivated.
import { getQueueToken } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Knex } from 'knex';
import { DeleteWorkspaceService } from '@/modules/EE/Workspaces/commands/DeleteWorkspace.service';
import { DeleteWorkspaceQueue } from '@/modules/EE/Workspaces/Workspaces.types';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { app, authenticatedUserId, orgainzationId } from './init-app-test';

describe('Evenbooks jobs of a suspended company (e2e)', () => {
  let knex: Knex;
  let tenantId: number;
  let queue: Queue;
  let deleted: jest.SpyInstance;

  const reactivate = () =>
    knex('ob_tenant_suspensions').where({ tenantId }).del();
  const suspend = async () => {
    await reactivate();
    await knex('ob_tenant_suspensions').insert({
      tenantId,
      suspendedBy: authenticatedUserId,
      suspendedAt: new Date(),
      reason: 'Test',
    });
  };
  const addJob = () =>
    queue.add(
      'delete-workspace',
      { organizationId: orgainzationId, userId: authenticatedUserId },
      { attempts: 2 },
    );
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
    const tenant = await knex('tenants')
      .where({ organizationId: orgainzationId })
      .first();
    tenantId = Number(tenant.id);
    queue = app.get<Queue>(getQueueToken(DeleteWorkspaceQueue), {
      strict: false,
    });
  });
  beforeEach(() => {
    // The other suites share this company: it is never really deleted.
    deleted = jest
      .spyOn(DeleteWorkspaceService.prototype, 'deleteWorkspace')
      .mockResolvedValue(undefined);
  });
  afterEach(async () => {
    await reactivate();
    jest.restoreAllMocks();
  });

  it('does not delete it while suspended, and uses up no attempts', async () => {
    await suspend();
    const { id } = await addJob();
    const CHECKS = 12;
    for (let n = 1; n <= CHECKS; n++) {
      const job = await reaches(id!, 'delayed', n);
      expect(job.attemptsMade).toBe(0);
      expect(deleted).not.toHaveBeenCalled();
      if (n === CHECKS) await reactivate();
      await job.promote();
    }
    const done = await reaches(id!, 'completed', CHECKS + 1);
    expect(done.attemptsStarted).toBe(CHECKS + 1);
    expect(deleted).toHaveBeenCalledTimes(1);
    await done.remove();
  });

  it('waits when the suspension cannot be read', async () => {
    const read = jest
      .spyOn(TenantSuspensionService.prototype, 'isOrganizationSuspended')
      .mockRejectedValue(new Error('unavailable'));
    const { id } = await addJob();
    const job = await reaches(id!, 'delayed', 1);
    expect(job.attemptsMade).toBe(0);
    expect(deleted).not.toHaveBeenCalled();
    read.mockRestore();
    await job.promote();
    await (await reaches(id!, 'completed', 2)).remove();
    expect(deleted).toHaveBeenCalledTimes(1);
  });
});
