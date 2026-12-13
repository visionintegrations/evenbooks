import {
  Semaphore,
  UPSERT_ENGINE_CONCURRENCY,
  liveGateCount,
  runGated,
} from './UpsertGate';

describe('Semaphore', () => {
  it('runs at most `limit` tasks at once and frees slots on errors', async () => {
    const gate = new Semaphore(2);
    let inFlight = 0;
    let peak = 0;
    const task = (n: number, fail = false) =>
      gate.run(async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        if (fail) throw new Error(`task ${n}`);
        return n;
      });
    const results = await Promise.allSettled([
      task(1),
      task(2, true),
      task(3),
      task(4),
      task(5),
    ]);
    expect(peak).toBe(2);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(gate.inUse).toBe(0);
  });

  it('a request queued past the timeout gets a retryable 503 and leaves the queue', async () => {
    const gate = new Semaphore(1, 20);
    let release!: () => void;
    const holder = gate.run(() => new Promise<void>((r) => (release = r)));
    const error = await gate.run(async () => 'never').catch((e) => e);
    expect(error.errorType).toBe('UPSERT_BUSY');
    expect(error.httpStatus).toBe(503);
    expect(gate.waiting).toBe(0);
    release();
    await holder;
    expect(gate.inUse).toBe(0);
  });

  it('calls onIdle when the last task finishes', async () => {
    const onIdle = jest.fn();
    const gate = new Semaphore(2, 1000, onIdle);
    await Promise.all([gate.run(async () => 1), gate.run(async () => 2)]);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});

describe('runGated', () => {
  it('caps per organization and evicts idle organizations from the map', async () => {
    let inFlight = 0;
    let peak = 0;
    const work = () =>
      runGated('org-a', async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
      });
    const pending = Promise.all(Array.from({ length: 8 }, work));
    expect(liveGateCount()).toBe(1);
    await pending;
    expect(peak).toBe(UPSERT_ENGINE_CONCURRENCY);
    expect(liveGateCount()).toBe(0);
  });
});
