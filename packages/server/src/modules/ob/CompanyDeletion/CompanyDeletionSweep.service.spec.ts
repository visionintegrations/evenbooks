import { Logger } from '@nestjs/common';
import {
  CompanyDeletionSweep,
  QUEUE_READ_TIMEOUT_MS,
} from './CompanyDeletionSweep.service';

const job = (organizationId?: string) => ({ data: { organizationId } });

/** Companies a and b are marked as being deleted. */
const build = (getJobs: jest.Mock) => {
  const released: string[] = [];
  const tenants = {
    query: () => ({
      select: () => ({
        where: async () => [{ organizationId: 'a' }, { organizationId: 'b' }],
      }),
    }),
  };
  const release = async (id: string, isAbandoned: () => Promise<boolean>) => {
    if (await isAbandoned()) released.push(id);
  };
  const sweep = new CompanyDeletionSweep(
    tenants as any,
    { getJobs } as any,
    { release } as any,
  );
  return { sweep, released };
};

describe('the sweep for abandoned deletions', () => {
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('releases the companies without a live job', async () => {
    const getJobs = jest.fn(async () => [job('a')]);
    const { sweep, released } = build(getJobs);
    await sweep.sweep();
    expect(released).toEqual(['b']);
    expect(getJobs).toHaveBeenCalledWith(
      ['active', 'waiting', 'paused', 'delayed', 'prioritized'],
      0,
      -1,
    );
  });

  it('reads the queue again under the lock', async () => {
    const getJobs = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([job('b')]);
    const { sweep, released } = build(getJobs);
    await sweep.sweep();
    expect(released).toEqual(['a']);
  });

  it.each([
    ['fails', async () => Promise.reject(new Error('no redis'))],
    ['has a job that is gone', async () => [undefined]],
    ['has a job that names no company', async () => [job()]],
  ])('releases nothing when the queue %s', async (_name, read) => {
    const { sweep, released } = build(jest.fn(read));
    await sweep.sweep();
    expect(released).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('releases nothing when the queue does not answer, and runs again', async () => {
    jest.useFakeTimers();
    const getJobs = jest.fn((): Promise<any> => new Promise(() => {}));
    const { sweep, released } = build(getJobs);
    expect(sweep.onApplicationBootstrap()).toBeUndefined();
    const first = sweep.sweep();
    await jest.advanceTimersByTimeAsync(QUEUE_READ_TIMEOUT_MS);
    await first;
    expect(getJobs).toHaveBeenCalledTimes(1);
    expect(released).toEqual([]);

    getJobs.mockResolvedValue([]);
    await sweep.sweep();
    expect(released).toEqual(['a', 'b']);
  });

  describe('a company whose database is gone', () => {
    const payload = { organizationId: 'a', userId: 9, tenantId: 1 };
    const requeue = async (getJob: jest.Mock, sweeps = 1) => {
      const add = jest.fn(async () => ({}));
      const tenants = {
        query: () => ({
          select: () => ({ where: async () => [{ organizationId: 'a' }] }),
        }),
      };
      const failures: unknown[] = [];
      const release = async (_id: string, _is: unknown, finish: any) =>
        finish(payload).catch((thrown: unknown) => failures.push(thrown));
      const sweep = new CompanyDeletionSweep(
        tenants as any,
        { getJobs: async () => [], getJob, add } as any,
        { release } as any,
      );
      for (let i = 0; i < sweeps; i++) await sweep.sweep();
      return { add, failures };
    };
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });

    it('is queued again, with an id of its own', async () => {
      const { add } = await requeue(jest.fn(async () => undefined));
      expect(add.mock.calls).toEqual([
        [
          'delete-workspace',
          payload,
          {
            jobId: 'requeue-1',
            attempts: 10,
            backoff: { type: 'exponential', delay: 10000 },
            removeOnComplete: true,
            removeOnFail: false,
          },
        ],
      ]);
    });

    it('is not queued a second time', async () => {
      const getJob = jest.fn(async () => ({
        id: 'requeue-1',
        isFailed: async () => false,
      }));
      const { add } = await requeue(getJob);
      expect(getJob).toHaveBeenCalledWith('requeue-1');
      expect(add).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('warns that an operator is needed when the earlier job failed', async () => {
      const getJob = jest.fn(async () => ({
        id: 'requeue-1',
        isFailed: async () => true,
      }));
      const { add } = await requeue(getJob);
      expect(add).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('needs an operator');
    });

    it('warns once per failed job, not on every sweep', async () => {
      const getJob = jest.fn(async () => ({
        id: 'requeue-1',
        isFailed: async () => true,
      }));
      await requeue(getJob, 3);
      expect(getJob).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('is not queued when the queue cannot say whether it was', async () => {
      const { add, failures } = await requeue(
        jest.fn().mockRejectedValue(new Error('no redis')),
      );
      expect(add).not.toHaveBeenCalled();
      expect(failures).toHaveLength(1);
    });
  });
});
