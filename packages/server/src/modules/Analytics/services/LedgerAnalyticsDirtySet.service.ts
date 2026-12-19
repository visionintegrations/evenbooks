import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { RedisService } from '@liaoliaots/nestjs-redis';
import { LEDGER_ANALYTICS_DIRTY_SET_KEY } from '../Analytics.constants';

/** Removes the mark of an organization only if it still has the given token. */
const UNMARK_SCRIPT = `
if redis.call('HGET', KEYS[1], ARGV[1]) == ARGV[2] then
  return redis.call('HDEL', KEYS[1], ARGV[1])
end
return 0`;

/**
 * Tracks the organizations whose ledger deltas failed to sync to
 * the ClickHouse analytics store, so the reconcile job rebuilds them.
 * Evenbooks: a hash of organization id to token. Every mark has a new token, so
 * a rebuild never removes a mark that was set after it started.
 */
@Injectable()
export class LedgerAnalyticsDirtySet {
  constructor(private readonly redisService: RedisService) {}

  /**
   * Marks the given organization as dirty.
   * @param {string} organizationId
   */
  public async mark(organizationId: string): Promise<void> {
    try {
      await this.markOrThrow(organizationId);
    } catch {
      // Ignore, the full reconcile job will catch the drift.
    }
  }

  /**
   * Evenbooks: marks the organization, and throws when it can't, for a caller
   * that has no other way to restore its amounts.
   * @param {string} organizationId
   */
  public async markOrThrow(organizationId: string): Promise<void> {
    await this.redisService
      .getOrThrow()
      .hset(LEDGER_ANALYTICS_DIRTY_SET_KEY, organizationId, randomUUID());
  }

  /**
   * Removes the given organization from the dirty set, unless it was marked
   * again since `list` returned this token.
   * @param {string} organizationId
   * @param {string} token
   */
  public async unmark(organizationId: string, token: string): Promise<void> {
    try {
      await this.redisService
        .getOrThrow()
        .eval(
          UNMARK_SCRIPT,
          1,
          LEDGER_ANALYTICS_DIRTY_SET_KEY,
          organizationId,
          token,
        );
    } catch {
      // Ignore.
    }
  }

  /**
   * Retrieves the dirty organizations, each with the token of its mark.
   * @returns {Promise<[string, string][]>}
   */
  public async list(): Promise<[organizationId: string, token: string][]> {
    try {
      const marks = await this.redisService
        .getOrThrow()
        .hgetall(LEDGER_ANALYTICS_DIRTY_SET_KEY);
      return Object.entries(marks);
    } catch {
      return [];
    }
  }
}
