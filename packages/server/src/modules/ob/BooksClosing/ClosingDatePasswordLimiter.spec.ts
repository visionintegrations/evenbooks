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

  it('sets the expiry and increments atomically in one MULTI (no separate EXPIRE)', async () => {
    const data = new Map<string, number>();
    const cmds: any[][] = [];
    const redis: any = {
      status: 'ready',
      multi: jest.fn(() => {
        const queued: any[][] = [];
        const tx: any = {
          set: (...a: any[]) => (queued.push(['set', ...a]), tx),
          incr: (...a: any[]) => (queued.push(['incr', ...a]), tx),
          exec: async () => {
            cmds.push(...queued);
            return queued.map(([op, k]) => {
              if (op === 'set' && !data.has(k)) data.set(k, 0);
              if (op === 'incr') data.set(k, (data.get(k) ?? 0) + 1);
              return [null, data.get(k)];
            });
          },
        };
        return tx;
      }),
      incr: jest.fn(),
      expire: jest.fn(),
      get: jest.fn(async (k: string) =>
        data.has(k) ? String(data.get(k)) : null,
      ),
      del: jest.fn(),
    };
    const limiter = new ClosingDatePasswordLimiter({
      getOrNil: () => redis,
    } as any);
    for (let i = 0; i < 5; i++) await limiter.recordFailure('org1:7');
    expect(redis.incr).not.toHaveBeenCalled();
    expect(redis.expire).not.toHaveBeenCalled();
    expect(cmds.slice(0, 2)).toEqual([
      ['set', 'ob:closing-date-pw:org1:7', 0, 'EX', 900, 'NX'],
      ['incr', 'ob:closing-date-pw:org1:7'],
    ]);
    expect(await limiter.isLocked('org1:7')).toBe(true);
  });

  const lock = async (l: ClosingDatePasswordLimiter, k: string) => {
    for (let i = 0; i < 5; i++) await l.recordFailure(k);
  };
  const keys = (l: any, org: string) => [...(l.memory.get(org)?.keys() ?? [])];

  it('caps each org partition: sweeps expired entries, then evicts the oldest unlocked', async () => {
    let now = 0;
    const limiter = new ClosingDatePasswordLimiter(undefined, () => now);
    (limiter as any).maxKeysPerOrg = 3;
    await limiter.recordFailure('o1:a');
    await limiter.recordFailure('o1:b');
    now = 15 * 60 * 1000 + 1; // a and b expired
    await limiter.recordFailure('o1:c');
    await limiter.recordFailure('o1:d');
    await limiter.recordFailure('o1:e'); // full: sweep drops a and b
    expect(keys(limiter, 'o1')).toEqual(['o1:c', 'o1:d', 'o1:e']);
    await limiter.recordFailure('o1:f'); // nothing expired: evict oldest unlocked (c)
    expect(keys(limiter, 'o1')).toEqual(['o1:d', 'o1:e', 'o1:f']);
  });

  it('never evicts a locked entry; a partition full of locks fails closed only for that org', async () => {
    const limiter = new ClosingDatePasswordLimiter(undefined, () => 0);
    (limiter as any).maxKeysPerOrg = 3;
    await lock(limiter, 'o1:locked1');
    await limiter.recordFailure('o1:open1');
    await lock(limiter, 'o1:locked2');
    await limiter.recordFailure('o1:new1'); // evicts open1, not the older locked1
    expect(keys(limiter, 'o1')).toEqual([
      'o1:locked1',
      'o1:locked2',
      'o1:new1',
    ]);
    await lock(limiter, 'o1:new1');
    expect(await limiter.isLocked('o1:stranger')).toBe(true);
    await limiter.recordFailure('o1:stranger');
    expect(keys(limiter, 'o1')).not.toContain('o1:stranger');
    // Another org is unaffected.
    expect(await limiter.isLocked('o2:user')).toBe(false);
    await limiter.recordFailure('o2:user');
    expect(keys(limiter, 'o2')).toEqual(['o2:user']);
  });

  it('at the global guard, evicts the soonest-expiring entry of the largest org and never fails closed across orgs', async () => {
    let now = 0;
    const limiter = new ClosingDatePasswordLimiter(undefined, () => now);
    (limiter as any).maxKeysPerOrg = 10;
    (limiter as any).maxMemoryKeys = 4;
    await lock(limiter, 'big:u1'); // t=0, soonest to expire
    now = 1000;
    await lock(limiter, 'big:u2');
    await lock(limiter, 'big:u3');
    await lock(limiter, 'small:u1');
    now = 2000;
    expect(await limiter.isLocked('other:u1')).toBe(false);
    await limiter.recordFailure('other:u1');
    expect(keys(limiter, 'big')).toEqual(['big:u2', 'big:u3']);
    expect(keys(limiter, 'small')).toEqual(['small:u1']);
    expect(keys(limiter, 'other')).toEqual(['other:u1']);
  });

  it('falls back to memory when redis errors', async () => {
    const redis: any = {
      status: 'ready',
      multi: () => ({
        set() {
          return this;
        },
        incr() {
          return this;
        },
        exec: jest.fn().mockRejectedValue(new Error('down')),
      }),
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
