/**
 * Evenbooks (A1): limits closing-date password guesses per tenant and user:
 * 5 failures in 15 minutes lock that user out until the window expires.
 * Uses the engine's Redis when it is ready, else an in-memory fallback.
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { RedisService } from '@liaoliaots/nestjs-redis';

export const MAX_PASSWORD_FAILURES = 5;
export const PASSWORD_WINDOW_SECONDS = 15 * 60;
const PREFIX = 'ob:closing-date-pw:';
/** Optional clock override (tests); unset in the app, so Date.now is used. */
export const CLOSING_DATE_LIMITER_CLOCK = 'OB_CLOSING_DATE_LIMITER_CLOCK';

@Injectable()
export class ClosingDatePasswordLimiter {
  private readonly memory = new Map<string, { count: number; until: number }>();
  private readonly maxMemoryKeys = 10_000;

  constructor(
    @Optional() private readonly redisService?: RedisService,
    @Optional()
    @Inject(CLOSING_DATE_LIMITER_CLOCK)
    private readonly now: () => number = Date.now,
  ) {}

  private redis(): any {
    try {
      const r: any = this.redisService?.getOrNil();
      return r?.status === 'ready' ? r : null;
    } catch {
      return null;
    }
  }

  /** Bounds the in-memory fallback: sweep expired entries, then evict the oldest. */
  private makeRoom() {
    if (this.memory.size < this.maxMemoryKeys) return;
    const now = this.now();
    for (const [k, v] of this.memory) if (v.until <= now) this.memory.delete(k);
    while (this.memory.size >= this.maxMemoryKeys) {
      this.memory.delete(this.memory.keys().next().value);
    }
  }

  private memoryEntry(key: string) {
    const e = this.memory.get(key);
    if (e && e.until <= this.now()) {
      this.memory.delete(key);
      return undefined;
    }
    return e;
  }

  async isLocked(key: string): Promise<boolean> {
    const redis = this.redis();
    if (redis) {
      try {
        return Number(await redis.get(PREFIX + key)) >= MAX_PASSWORD_FAILURES;
      } catch {
        /* fall back to memory */
      }
    }
    return (this.memoryEntry(key)?.count ?? 0) >= MAX_PASSWORD_FAILURES;
  }

  async recordFailure(key: string): Promise<void> {
    const redis = this.redis();
    if (redis) {
      try {
        // One MULTI: create the key with its expiry if absent, then count. The key can
        // never exist without a TTL, so a failure can't leave a permanent lockout.
        const k = PREFIX + key;
        const res = await redis
          .multi()
          .set(k, 0, 'EX', PASSWORD_WINDOW_SECONDS, 'NX')
          .incr(k)
          .exec();
        const err = res?.find((r: any) => r?.[0])?.[0];
        if (!res || err) throw err ?? new Error('redis MULTI aborted');
        return;
      } catch {
        /* fall back to memory */
      }
    }
    const e = this.memoryEntry(key);
    if (e) {
      e.count += 1;
      return;
    }
    this.makeRoom();
    this.memory.set(key, {
      count: 1,
      until: this.now() + PASSWORD_WINDOW_SECONDS * 1000,
    });
  }

  async reset(key: string): Promise<void> {
    this.memory.delete(key);
    const redis = this.redis();
    if (redis) {
      try {
        await redis.del(PREFIX + key);
      } catch {
        /* memory already cleared */
      }
    }
  }
}
