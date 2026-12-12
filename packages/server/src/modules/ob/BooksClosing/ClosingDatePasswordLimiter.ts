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
        const count = await redis.incr(PREFIX + key);
        if (count === 1)
          await redis.expire(PREFIX + key, PASSWORD_WINDOW_SECONDS);
        return;
      } catch {
        /* fall back to memory */
      }
    }
    const e = this.memoryEntry(key);
    if (e) e.count += 1;
    else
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
