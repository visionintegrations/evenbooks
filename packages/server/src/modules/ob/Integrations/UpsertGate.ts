/**
 * Evenbooks A6: caps how many engine creates/edits upserts run at once per organization, in this
 * process. The tenant knex pool has 7 connections and an engine create or edit can need two
 * (it validates on pooled connections, then holds its own transaction). A burst of upserts of
 * one key otherwise becomes many parallel engine edits of one row, which wait on each other's
 * row lock while holding connections and starve the pool. Waiting here costs no connection.
 */
export const UPSERT_ENGINE_CONCURRENCY = 3;

export class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  get inUse(): number {
    return this.active;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await work();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

const gates = new Map<string, Semaphore>();

/** The shared gate of one organization. */
export function upsertGate(organizationId: string | undefined): Semaphore {
  const key = organizationId ?? '';
  let gate = gates.get(key);
  if (!gate) {
    gate = new Semaphore(UPSERT_ENGINE_CONCURRENCY);
    gates.set(key, gate);
  }
  return gate;
}
