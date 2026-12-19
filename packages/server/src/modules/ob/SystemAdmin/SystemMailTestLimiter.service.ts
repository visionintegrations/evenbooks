import { Injectable } from '@nestjs/common';
import { RedisService } from '@liaoliaots/nestjs-redis';

export const MAIL_TESTS_PER_WINDOW = 3;
export const MAIL_TEST_WINDOW_SECONDS = 10 * 60;

/** Test messages per admin, in fixed windows over all server instances. */
@Injectable()
export class SystemMailTestLimiter {
  constructor(private readonly redisService: RedisService) {}

  /** `error` when Redis can't tell: the caller refuses, so no limit is skipped. */
  async consume(
    userId: number,
    now = Date.now(),
  ): Promise<'ok' | 'limited' | 'error'> {
    const window = Math.floor(now / 1000 / MAIL_TEST_WINDOW_SECONDS);
    const key = `ob:system:mail-test:${userId}:${window}`;
    try {
      const redis = this.redisService.getOrThrow();
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, MAIL_TEST_WINDOW_SECONDS);
      return count > MAIL_TESTS_PER_WINDOW ? 'limited' : 'ok';
    } catch {
      return 'error';
    }
  }
}
