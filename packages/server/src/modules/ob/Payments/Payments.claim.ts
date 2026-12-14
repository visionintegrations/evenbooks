/** Evenbooks M7a: helpers for the webhook idempotency claim. */
import { HttpException } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/** MySQL duplicate key, raw (knex) or wrapped by Objection (UniqueViolationError / nativeError). */
export function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as {
    code?: string;
    name?: string;
    nativeError?: { code?: string };
  };
  return (
    e.code === 'ER_DUP_ENTRY' ||
    e.nativeError?.code === 'ER_DUP_ENTRY' ||
    e.name === 'UniqueViolationError'
  );
}

/** A DB driver / socket error (deadlock, lock wait, lost connection) or a Knex pool timeout. */
function isTransientInfraError(error: object): boolean {
  const e = error as {
    code?: unknown;
    errno?: unknown;
    name?: string;
    nativeError?: { code?: unknown; errno?: unknown };
  };
  return (
    e.code !== undefined ||
    e.errno !== undefined ||
    e.nativeError?.code !== undefined ||
    e.nativeError?.errno !== undefined ||
    e.name === 'KnexTimeoutError'
  );
}

/**
 * True only for the engine's business-rule refusals (ServiceError such as TRANSACTIONS_DATE_LOCKED,
 * or a NestJS 4xx HttpException). Anything else, and any error carrying a DB driver code/errno
 * (ER_LOCK_DEADLOCK, ECONNRESET, PROTOCOL_*, 40001, ...) or a Knex timeout, is transient: the
 * webhook must answer 5xx so the provider retries.
 */
export function isEngineRefusal(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  // Follow `cause` (a wrapped refusal is still a refusal); any transient layer makes it transient.
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (isTransientInfraError(current)) return false;
    if (current instanceof ServiceError) return true;
    if (current instanceof HttpException) {
      const status = current.getStatus();
      return status >= 400 && status < 500;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * In-process mutex per key. Concurrent deliveries for one checkout wait here instead of each
 * holding a tenant DB connection while blocked on the claim row (the tenant pool is small). The
 * unique claim row and the intent row lock stay the cross-process guarantee.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  get size() {
    return this.tails.size;
  }

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    const tail = current.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await current;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
