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
  const queue = {
    add: jest.fn(async (_name: string, data: any, opts: { jobId: string }) => {
      jobs.set(opts.jobId, { data, removed: false });
      return { id: opts.jobId };
    }),
    getJob: jest.fn(async (jobId: string) => {
      const job = jobs.get(jobId);
      if (!job || job.removed) return undefined;
      return {
        getState: jest.fn(async () => 'delayed'),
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

  return { service, pendingJobs, asOrganization, redisClient };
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

  it('still replaces the pending job when the same company schedules the same item again', async () => {
    const { service, pendingJobs, asOrganization } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-01-01');
    await service.scheduleComputeItemCost(1, '2026-01-02');

    const pending = pendingJobs();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      organizationId: 'org-a',
      itemId: 1,
      startingDate: '2026-01-02',
    });
  });

  it('keeps jobs for different items of the same company', async () => {
    const { service, pendingJobs, asOrganization } = createHarness();

    asOrganization('org-a');
    await service.scheduleComputeItemCost(1, '2026-01-01');
    await service.scheduleComputeItemCost(2, '2026-01-01');

    expect(pendingJobs()).toHaveLength(2);
  });
});
