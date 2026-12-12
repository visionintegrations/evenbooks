import { ClosingDatePasswordLimiter } from './ClosingDatePasswordLimiter';

describe('ClosingDatePasswordLimiter (A1)', () => {
  it('locks after 5 failures in the window and unlocks when it expires (in-memory)', async () => {
    let now = 1_000_000;
    const limiter = new ClosingDatePasswordLimiter(undefined, () => now);
    for (let i = 0; i < 4; i++) await limiter.recordFailure('org1:7');
    expect(await limiter.isLocked('org1:7')).toBe(false);
    await limiter.recordFailure('org1:7');
    expect(await limiter.isLocked('org1:7')).toBe(true);
    expect(await limiter.isLocked('org1:8')).toBe(false);
    expect(await limiter.isLocked('org2:7')).toBe(false);
    now += 15 * 60 * 1000 + 1;
    expect(await limiter.isLocked('org1:7')).toBe(false);
  });

  it('a successful password clears the failures', async () => {
    const limiter = new ClosingDatePasswordLimiter(undefined, () => 1);
    for (let i = 0; i < 4; i++) await limiter.recordFailure('k');
    await limiter.reset('k');
    await limiter.recordFailure('k');
    expect(await limiter.isLocked('k')).toBe(false);
  });

  it('uses redis INCR with a 15-minute expiry when redis is ready', async () => {
    const data = new Map<string, number>();
    const redis: any = {
      status: 'ready',
      incr: jest.fn(async (k: string) => {
        data.set(k, (data.get(k) ?? 0) + 1);
        return data.get(k);
      }),
      expire: jest.fn(async () => 1),
      get: jest.fn(async (k: string) =>
        data.has(k) ? String(data.get(k)) : null,
      ),
      del: jest.fn(async (k: string) => data.delete(k)),
    };
    const limiter = new ClosingDatePasswordLimiter({
      getOrNil: () => redis,
    } as any);
    for (let i = 0; i < 5; i++) await limiter.recordFailure('org1:7');
    expect(redis.expire).toHaveBeenCalledWith('ob:closing-date-pw:org1:7', 900);
    expect(await limiter.isLocked('org1:7')).toBe(true);
  });

  it('falls back to memory when redis errors', async () => {
    const redis: any = {
      status: 'ready',
      incr: jest.fn().mockRejectedValue(new Error('down')),
      get: jest.fn().mockRejectedValue(new Error('down')),
      expire: jest.fn(),
      del: jest.fn().mockRejectedValue(new Error('down')),
    };
    const limiter = new ClosingDatePasswordLimiter({
      getOrNil: () => redis,
    } as any);
    for (let i = 0; i < 5; i++) await limiter.recordFailure('k');
    expect(await limiter.isLocked('k')).toBe(true);
  });
});
