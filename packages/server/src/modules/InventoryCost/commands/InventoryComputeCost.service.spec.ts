import { InventoryComputeCostService } from './InventoryComputeCost.service';

/**
 * In-memory stand-ins for Redis and the BullMQ queue, enough to exercise the
 * debounce in `scheduleComputeItemCost`.
 */
function createHarness() {
  const store = new Map<string, string>();
  const redisClient = {
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
  };
  const redisService = { getOrThrow: jest.fn(() => redisClient) };

  const jobs = new Map<string, { data: any; removed: boolean }>();
  let state = 'delayed';
  const setState = (next: string) => {
    state = next;
  };
  const queue = {
    add: jest.fn(async (_name: string, data: any, opts: { jobId: string }) => {
      jobs.set(opts.jobId, { data, removed: false });
      return { id: opts.jobId };
    }),
    getJob: jest.fn(async (jobId: string) => {
      const job = jobs.get(jobId);
      if (!job || job.removed) return undefined;
      return {
        data: job.data,
        getState: jest.fn(async () => state),
        remove: jest.fn(async () => {
          job.removed = true;
        }),
      };
    }),
  };

  const context: Record<string, unknown> = {};
  const clsService = { get: jest.fn((key: string) => context[key]) };

  const service = new InventoryComputeCostService(
    {} as any,
    {} as any,
    clsService as any,
    redisService as any,
    queue as any,
    (() => ({})) as any,
    (() => ({})) as any,
  );

  const pendingJobs = () =>
    [...jobs.values()].filter((job) => !job.removed).map((job) => job.data);

  const asOrganization = (organizationId: string) => {
    context.organizationId = organizationId;
    context.userId = 1;
  };

  return { service, pendingJobs, asOrganization, redisClient, setState };
}

describe('InventoryComputeCostService.scheduleComputeItemCost', () => {
  it('keeps the pending job of each company when two companies schedule the same item id', async () => {
    const { service, pendingJobs, asOrganization } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-01-01');

    asOrganization('org-b');
    await service.scheduleComputeItemCost(1, '2026-01-02');

    const pending = pendingJobs();
    expect(pending).toHaveLength(2);
    expect(pending.map((job) => job.organizationId).sort()).toEqual([
      'org-a',
      'org-b',
    ]);
  });

  it('collapses repeat schedules of one item into one job from the earliest date', async () => {
    const { service, pendingJobs, asOrganization } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-01-01');
    await service.scheduleComputeItemCost(1, '2026-01-02');

    const pending = pendingJobs();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      organizationId: 'org-a',
      itemId: 1,
      startingDate: '2026-01-01',
    });
  });

  it('keeps the earlier date when the later date is scheduled first', async () => {
    const { service, pendingJobs, asOrganization } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-03-15');
    await service.scheduleComputeItemCost(1, '2026-02-01');
    await service.scheduleComputeItemCost(1, '2026-04-01');

    const pending = pendingJobs();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ itemId: 1, startingDate: '2026-02-01' });
  });

  it('does not carry the date of a job that is already running', async () => {
    const { service, pendingJobs, asOrganization, setState } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-01-01');
    setState('active');
    await service.scheduleComputeItemCost(1, '2026-01-05');

    const pending = pendingJobs();
    expect(pending).toHaveLength(2);
    expect(pending[1]).toMatchObject({ startingDate: '2026-01-05' });
  });

  it('keeps jobs for different items of the same company', async () => {
    const { service, pendingJobs, asOrganization } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-01-01');
    await service.scheduleComputeItemCost(2, '2026-01-01');

    expect(pendingJobs()).toHaveLength(2);
  });
});
