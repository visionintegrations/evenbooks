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
type Entry = { count: number; until: number };
/** Optional clock override (tests); unset in the app, so Date.now is used. */
export const CLOSING_DATE_LIMITER_CLOCK = 'OB_CLOSING_DATE_LIMITER_CLOCK';

@Injectable()
export class ClosingDatePasswordLimiter {
  /**
   * In-memory fallback, used ONLY when Redis is unavailable. Partitioned per organization
   * (keys are `org:user`) so one tenant can't affect another. Only users with
   * Preferences/Mutate reach the password check, so only they can create entries.
   */
  private readonly memory = new Map<string, Map<string, Entry>>();
  private readonly maxKeysPerOrg = 200;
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

  private orgOf(key: string): string {
    const i = key.indexOf(':');
    return i < 0 ? key : key.slice(0, i);
  }

  private totalKeys(): number {
    let n = 0;
    for (const part of this.memory.values()) n += part.size;
    return n;
  }

  /**
   * Makes room in one org's partition: drop expired entries, then the oldest entries
   * below the lock threshold. Locked entries are never evicted. Returns false when the
   * partition is full of live locked entries (that org's new keys then fail closed).
   */
  private makeRoomInOrg(part: Map<string, Entry>): boolean {
    if (part.size < this.maxKeysPerOrg) return true;
    const now = this.now();
    for (const [k, v] of part) if (v.until <= now) part.delete(k);
    for (const [k, v] of part) {
      if (part.size < this.maxKeysPerOrg) break;
      if (v.count < MAX_PASSWORD_FAILURES) part.delete(k);
    }
    return part.size < this.maxKeysPerOrg;
  }

  /**
   * Global memory guard: evict the soonest-expiring entry from the largest partition.
   * Never fails closed across orgs.
   */
  private ensureGlobalRoom() {
    while (this.totalKeys() >= this.maxMemoryKeys) {
      let largest: [string, Map<string, Entry>] | null = null;
      for (const entry of this.memory) {
        if (!largest || entry[1].size > largest[1].size) largest = entry;
      }
      if (!largest) return;
      let victim: string | null = null;
      let until = Infinity;
      for (const [k, v] of largest[1]) {
        if (v.until < until) {
          victim = k;
          until = v.until;
        }
      }
      if (victim) largest[1].delete(victim);
      if (largest[1].size === 0) this.memory.delete(largest[0]);
    }
  }

  private memoryEntry(key: string): Entry | undefined {
    const part = this.memory.get(this.orgOf(key));
    const e = part?.get(key);
    if (e && e.until <= this.now()) {
      part.delete(key);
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
    const e = this.memoryEntry(key);
    if (e) return e.count >= MAX_PASSWORD_FAILURES;
    // This org's partition is full of locked entries: its untracked keys fail closed.
    const part = this.memory.get(this.orgOf(key));
    return !!part && !this.makeRoomInOrg(part);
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
    const org = this.orgOf(key);
    let part = this.memory.get(org);
    // This org's partition is full of locked entries: don't track (isLocked fails closed).
    if (part && !this.makeRoomInOrg(part)) return;
    this.ensureGlobalRoom();
    part = this.memory.get(org);
    if (!part) this.memory.set(org, (part = new Map()));
    part.set(key, {
      count: 1,
      until: this.now() + PASSWORD_WINDOW_SECONDS * 1000,
    });
  }

  async reset(key: string): Promise<void> {
    this.memory.get(this.orgOf(key))?.delete(key);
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
