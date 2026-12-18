import {
  FeedbackRateLimiter,
  CounterStore,
} from './FeedbackRateLimiter.service';

const memoryStore = (): CounterStore & { counts: Map<string, number> } => {
  const counts = new Map<string, number>();
  return {
    counts,
    incr: async (k) => {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts.get(k)!;
    },
    expire: async () => 1,
  };
};

describe('FeedbackRateLimiter', () => {
  const limiter = new FeedbackRateLimiter({ getOrThrow: () => ({}) } as any);
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);

  it('allows 5 per 10 minutes then refuses', async () => {
    const store = memoryStore();
    for (let i = 0; i < 5; i++) {
      expect(await limiter.consumeFrom(store, 1, t0)).toBe('ok');
    }
    expect(await limiter.consumeFrom(store, 1, t0)).toBe('user_limited');
    expect(await limiter.consumeFrom(store, 2, t0)).toBe('ok');
  });

  it('allows 20 per day across windows', async () => {
    const store = memoryStore();
    let last = 'ok';
    for (let i = 0; i < 21; i++) {
      last = await limiter.consumeFrom(store, 1, t0 + i * 11 * 60 * 1000);
    }
    expect(last).toBe('user_limited');
  });

  it('applies a global daily cap', async () => {
    const store = memoryStore();
    let verdict = 'ok';
    for (let user = 1; user <= 201; user++) {
      verdict = await limiter.consumeFrom(store, user, t0);
    }
    expect(verdict).toBe('global_limited');
  });

  it('refuses when Redis fails', async () => {
    const broken = new FeedbackRateLimiter({
      getOrThrow: () => {
        throw new Error('down');
      },
    } as any);
    expect(await broken.consume(1)).toBe('error');
  });
});
