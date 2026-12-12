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

  it('caps the in-memory fallback: sweeps expired entries, then evicts the oldest', async () => {
    let now = 0;
    const limiter = new ClosingDatePasswordLimiter(undefined, () => now);
    (limiter as any).maxMemoryKeys = 3;
    await limiter.recordFailure('a');
    await limiter.recordFailure('b');
    now = 15 * 60 * 1000 + 1; // a and b expired
    await limiter.recordFailure('c');
    await limiter.recordFailure('d');
    await limiter.recordFailure('e'); // full: sweep drops a and b
    expect((limiter as any).memory.size).toBe(3);
    await limiter.recordFailure('f'); // full, nothing expired: evict oldest (c)
    expect((limiter as any).memory.size).toBe(3);
    expect([...(limiter as any).memory.keys()]).toEqual(['d', 'e', 'f']);
  });

  it('never evicts a locked entry; when full of locked entries a new key fails closed', async () => {
    const limiter = new ClosingDatePasswordLimiter(undefined, () => 0);
    (limiter as any).maxMemoryKeys = 3;
    for (let i = 0; i < 5; i++) await limiter.recordFailure('locked1');
    await limiter.recordFailure('open1');
    for (let i = 0; i < 5; i++) await limiter.recordFailure('locked2');
    await limiter.recordFailure('new1'); // evicts open1, not the older locked1
    expect([...(limiter as any).memory.keys()]).toEqual([
      'locked1',
      'locked2',
      'new1',
    ]);
    for (let i = 0; i < 4; i++) await limiter.recordFailure('new1'); // now locked too
    expect(await limiter.isLocked('locked1')).toBe(true);
    expect(await limiter.isLocked('stranger')).toBe(true);
    await limiter.recordFailure('stranger');
    expect((limiter as any).memory.has('stranger')).toBe(false);
    expect((limiter as any).memory.size).toBe(3);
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
