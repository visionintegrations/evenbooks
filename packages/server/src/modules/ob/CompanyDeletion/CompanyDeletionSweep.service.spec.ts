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
});
