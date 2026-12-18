import { Injectable } from '@nestjs/common';
import { RedisService } from '@liaoliaots/nestjs-redis';
import { FEEDBACK_RATE } from './Feedback.constants';

export type RateVerdict = 'ok' | 'user_limited' | 'global_limited' | 'error';

/** The part of Redis the limiter uses. */
export interface CounterStore {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/**
 * Fixed-window counters: per user (5 per 10 minutes and 20 per day) and one
 * global daily cap. If Redis is unavailable the answer is "error" and the
 * caller refuses, so the cap can never be skipped.
 */
@Injectable()
export class FeedbackRateLimiter {
  constructor(private readonly redisService: RedisService) {}

  private store(): CounterStore {
    return this.redisService.getOrThrow() as unknown as CounterStore;
  }

  async consume(userId: number, now = Date.now()): Promise<RateVerdict> {
    try {
      return await this.consumeFrom(this.store(), userId, now);
    } catch {
      return 'error';
    }
  }

  async consumeFrom(
    store: CounterStore,
    userId: number,
    now: number,
  ): Promise<RateVerdict> {
    const sec = Math.floor(now / 1000);
    const bump = async (key: string, ttl: number) => {
      const n = await store.incr(key);
      if (n === 1) await store.expire(key, ttl);
      return n;
    };
    const { userWindowSeconds, daySeconds } = FEEDBACK_RATE;
    const short = await bump(
      `ob:feedback:u:${userId}:w:${Math.floor(sec / userWindowSeconds)}`,
      userWindowSeconds,
    );
    if (short > FEEDBACK_RATE.userPerWindow) return 'user_limited';
    const day = Math.floor(sec / daySeconds);
    const daily = await bump(`ob:feedback:u:${userId}:d:${day}`, daySeconds);
    if (daily > FEEDBACK_RATE.userPerDay) return 'user_limited';
    const global = await bump(`ob:feedback:g:d:${day}`, daySeconds);
    if (global > FEEDBACK_RATE.globalPerDay) return 'global_limited';
    return 'ok';
  }
}
