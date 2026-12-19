import { SystemMailTestLimiter } from './SystemMailTestLimiter.service';

const limiter = (redis: any) =>
  new SystemMailTestLimiter({ getOrThrow: () => redis } as any);

describe('SystemMailTestLimiter', () => {
  it('allows three per admin and window', async () => {
    const counts = new Map<string, number>();
    const redis = {
      incr: jest.fn(async (key: string) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return counts.get(key);
      }),
      expire: jest.fn(),
    };
    const tests = limiter(redis);
    const all = await Promise.all(
      Array.from({ length: 5 }, () => tests.consume(12, 0)),
    );
    expect(all).toEqual(['ok', 'ok', 'ok', 'limited', 'limited']);
    expect(await tests.consume(13, 0)).toBe('ok');
    expect(await tests.consume(12, 600_000)).toBe('ok');
    expect(redis.expire).toHaveBeenCalledWith(expect.any(String), 600);
  });

  it('says so when Redis cannot tell', async () => {
    const incr = jest.fn().mockRejectedValue(new Error('gone'));
    expect(await limiter({ incr }).consume(12)).toBe('error');
  });
});
