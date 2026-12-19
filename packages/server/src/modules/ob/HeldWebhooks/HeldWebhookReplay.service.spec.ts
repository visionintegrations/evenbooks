import { HeldWebhookReplayService } from './HeldWebhookReplay.service';

/** The replay over an in-memory table. Company 1 exists. */
const build = (rows: any[]) => {
  const state = { suspended: false, applied: [] as string[] };
  const apply = jest.fn(async (_tenant: unknown, row: any) => {
    state.applied.push(row.eventId);
  });
  const held = {
    findOrderKeys: async () => [...new Set(rows.map((r) => r.orderKey))],
    findNext: async (_id: number, key: string) =>
      rows
        .filter((r) => r.orderKey === key)
        .sort((a, b) => a.occurredAt - b.occurredAt || a.id - b.id)[0],
    remove: jest.fn(async (id: number) => {
      rows.splice(
        rows.findIndex((r) => r.id === id),
        1,
      );
    }),
    recordFailure: async (row: any) => {
      row.status = 'failed';
      row.nextAttemptAt = new Date(Date.now() + 60000);
    },
  };
  const service = new HeldWebhookReplayService(
    held as any,
    { find: async () => (state.suspended ? {} : null) } as any,
    { apply } as any,
    { query: () => ({ findById: async () => ({ id: 1 }) }) } as any,
  );
  return { service, state, apply, held, rows };
};
const row = (id: number, orderKey: string, occurredAt = id) => ({
  id,
  orderKey,
  occurredAt,
  eventId: `evt_${id}`,
  source: 'payments:test',
  status: 'waiting',
  nextAttemptAt: null as Date | null,
});

describe('replay of held provider events', () => {
  it('applies each payment in the order it happened and keeps nothing', async () => {
    const { service, state, rows } = build([
      row(1, 'a', 20),
      row(2, 'b'),
      row(3, 'a', 10),
    ]);
    await service.replay(1);
    expect(state.applied).toEqual(['evt_3', 'evt_1', 'evt_2']);
    expect(rows).toEqual([]);
  });

  it('keeps a failed event and those behind it, then retries in order', async () => {
    const { service, state, apply, rows } = build([
      row(1, 'a'),
      row(2, 'a'),
      row(3, 'b'),
    ]);
    apply.mockRejectedValueOnce(new Error('down'));
    await service.replay(1);
    expect(state.applied).toEqual(['evt_3']);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [1, 'failed'],
      [2, 'waiting'],
    ]);
    // Not due yet: nothing overtakes it.
    await service.replay(1);
    expect(state.applied).toEqual(['evt_3']);

    rows[0].nextAttemptAt = null;
    await service.replay(1);
    expect(state.applied).toEqual(['evt_3', 'evt_1', 'evt_2']);
  });

  it('goes on after a crash between applying and deleting', async () => {
    const { service, state, held, rows } = build([row(1, 'a'), row(2, 'a')]);
    held.remove.mockRejectedValueOnce(new Error('crash'));
    await expect(service.replay(1)).rejects.toThrow('crash');
    expect(rows).toHaveLength(2);
    await service.replay(1);
    // The second time, the company's own records make it a duplicate.
    expect(state.applied).toEqual(['evt_1', 'evt_1', 'evt_2']);
    expect(rows).toEqual([]);
  });

  it('stops when the company is suspended again', async () => {
    const { service, state, apply, rows } = build([row(1, 'a'), row(2, 'a')]);
    apply.mockImplementationOnce(async () => {
      state.suspended = true;
    });
    await service.replay(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(rows.map((r) => r.id)).toEqual([2]);
  });
});
