import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks A6: caps how many engine creates/edits upserts run at once per organization, in this
 * process (so the cap is UPSERT_ENGINE_CONCURRENCY x server replicas). The tenant knex pool has 7
 * connections and an engine create or edit can need two (it validates on pooled connections,
 * then holds its own transaction). A burst of upserts of one key otherwise becomes many parallel
 * engine edits of one row, which wait on each other's row lock while holding connections and
 * starve the pool. Waiting here costs no connection.
 */
export const UPSERT_ENGINE_CONCURRENCY = 3;
/** Longest time a request queues at the gate before a retryable 503. */
export const UPSERT_GATE_TIMEOUT_MS = 30_000;

export const gateBusyError = () =>
  new ServiceError(
    'UPSERT_BUSY',
    'Too many integration writes are queued for this organization. Retry shortly.',
    { retryable: true },
    HttpStatus.SERVICE_UNAVAILABLE,
  );

export class Semaphore {
  private active = 0;
  private readonly queue: Array<{ grant: () => void }> = [];

  constructor(
    private readonly limit: number,
    private readonly timeoutMs = UPSERT_GATE_TIMEOUT_MS,
    private readonly onIdle?: () => void,
  ) {}

  get inUse(): number {
    return this.active;
  }

  get waiting(): number {
    return this.queue.length;
  }

  /** Takes a slot synchronously when one is free; otherwise queues (at most `timeoutMs`). */
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active < this.limit) {
      this.active++;
    } else {
      await new Promise<void>((resolve, reject) => {
        const entry = { grant: () => (clearTimeout(timer), resolve()) };
        const timer = setTimeout(() => {
          const i = this.queue.indexOf(entry);
          if (i >= 0) this.queue.splice(i, 1);
          reject(gateBusyError());
        }, this.timeoutMs);
        this.queue.push(entry);
      });
    }
    try {
      return await work();
    } finally {
      const next = this.queue.shift();
      if (next) {
        next.grant();
      } else {
        this.active--;
        if (this.active === 0) this.onIdle?.();
      }
    }
  }
}

const gates = new Map<string, Semaphore>();

/**
 * Runs `work` through the organization's gate. The gate is looked up and entered in the same
 * synchronous step, and an idle gate is removed from the map, so the map only holds busy orgs.
 */
export function runGated<T>(
  organizationId: string | undefined,
  work: () => Promise<T>,
): Promise<T> {
  const key = organizationId ?? '';
  let gate = gates.get(key);
  if (!gate) {
    const created = new Semaphore(
      UPSERT_ENGINE_CONCURRENCY,
      UPSERT_GATE_TIMEOUT_MS,
      () => {
        if (gates.get(key) === created && created.inUse === 0)
          gates.delete(key);
      },
    );
    gate = created;
    gates.set(key, gate);
  }
  return gate.run(work);
}

/** Number of organizations with a live gate (for tests). */
export const liveGateCount = () => gates.size;
