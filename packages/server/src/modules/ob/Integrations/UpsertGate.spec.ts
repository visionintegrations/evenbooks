import { Semaphore, UPSERT_ENGINE_CONCURRENCY, upsertGate } from './UpsertGate';

describe('Semaphore', () => {
  it('runs at most `limit` tasks at once, in arrival order, and frees slots on errors', async () => {
    const gate = new Semaphore(2);
    let inFlight = 0;
    let peak = 0;
    const order: number[] = [];
    const task = (n: number, fail = false) =>
      gate.run(async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        order.push(n);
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
    expect(order.slice(0, 2).sort()).toEqual([1, 2]);
    expect(gate.inUse).toBe(0);
  });

  it('gives each organization one shared gate', () => {
    expect(upsertGate('org-a')).toBe(upsertGate('org-a'));
    expect(upsertGate('org-a')).not.toBe(upsertGate('org-b'));
    expect(UPSERT_ENGINE_CONCURRENCY).toBe(3);
  });
});
