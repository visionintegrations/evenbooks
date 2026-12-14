/** Evenbooks M7a: helpers for the webhook idempotency claim. */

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
