import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import {
  adjustmentBody,
  belowZeroLines,
  engineAdjustments,
  mapAdjustment,
  sampleAdjustments,
} from './inventory-adjustments';

describe('inventory adjustments wire shape (M8 P8, G19)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setSession(null);
  });

  it('sends a snake_case body with whole quantities and two-decimal costs', () => {
    expect(
      adjustmentBody({
        date: '2026-12-01',
        referenceNo: '',
        adjustmentAccountId: '7',
        memo: 'Count',
        lines: [
          { itemId: '1', quantityChange: 10, unitCost: 500 },
          { itemId: '2', quantityChange: -3, unitCost: null },
        ],
      }),
    ).toEqual({
      date: '2026-12-01',
      adjustment_account_id: 7,
      memo: 'Count',
      lines: [
        { item_id: 1, quantity_change: 10, unit_cost: 5 },
        { item_id: 2, quantity_change: -3 },
      ],
    });
  });

  it('maps an engine adjustment with a signed change and its value', () => {
    const a = mapAdjustment(
      {
        id: 4,
        date: '2026-12-01T00:00:00.000Z',
        type: 'decrement',
        adjustmentAccountId: 7,
        adjustmentAccount: { id: 7, name: 'Inventory Shrinkage' },
        reason: 'Damaged',
        referenceNo: 'ADJ-1',
        publishedAt: '2026-12-01',
        entries: [
          { id: 1, itemId: 2, quantity: 3, cost: 5, value: 15, item: { id: 2, name: 'Shelf bracket' } },
        ],
      },
      false,
    );
    expect(a).toEqual({
      id: '4',
      date: '2026-12-01',
      referenceNo: 'ADJ-1',
      type: 'decrement',
      adjustmentAccountId: '7',
      adjustmentAccountName: 'Inventory Shrinkage',
      memo: 'Damaged',
      itemId: '2',
      itemName: 'Shelf bracket',
      quantityChange: -3,
      unitCost: 500,
      value: 1500,
      status: 'posted',
    });
    expect(
      mapAdjustment({ id: 5, date: '2026-12-01', type: 'increment', adjustmentAccountId: 7 }, true).status,
    ).toBe('voided');
    // The engine stores no entry value: an increase is qty × cost.
    const inc = { id: 6, date: '2026-12-01', type: 'increment', adjustmentAccountId: 7 };
    expect(
      mapAdjustment({ ...inc, entries: [{ itemId: 2, quantity: 10, cost: 5, value: null }] }, false).value,
    ).toBe(5000);
  });

  it('posts with the idempotency key, lists newest first with void status, and voids', async () => {
    const calls = stubEngine((req) => {
      const p = new URL(req.url).pathname;
      if (req.method === 'POST' && p === '/api/ob/inventory-adjustments') return { body: { ids: [11, 12] } };
      if (p === '/api/inventory-adjustments')
        return {
          body: {
            data: [
              { id: 1, date: '2026-11-01', type: 'increment', adjustment_account_id: 7, entries: [] },
              { id: 2, date: '2026-12-01', type: 'decrement', adjustment_account_id: 7, entries: [] },
            ],
            pagination: {},
          },
        };
      if (p === '/api/voids') return { body: { data: [{ document_id: 1 }] } };
      if (p === '/api/inventory-adjustments/1/void') return { body: { data: {} } };
      return undefined;
    });
    const res = await engineAdjustments.create(
      { date: '2026-12-01', referenceNo: '', adjustmentAccountId: '7', memo: '', lines: [] },
      'key-1',
    );
    expect(res).toEqual({ ids: ['11', '12'] });
    const list = await engineAdjustments.list();
    expect(list.map((a) => [a.id, a.status])).toEqual([
      ['2', 'posted'],
      ['1', 'voided'],
    ]);
    await engineAdjustments.void('1');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/ob/inventory-adjustments',
      'GET /api/inventory-adjustments',
      'GET /api/voids',
      'POST /api/inventory-adjustments/1/void',
    ]);
    expect(calls[2]!.search).toContain('document_type=InventoryAdjustment');
    const fetchMock = globalThis.fetch as unknown as { mock: { calls: [Request][] } };
    expect(fetchMock.mock.calls[0]![0].headers.get('Idempotency-Key')).toBe('key-1');
  });

  it('reads the below-zero payload from an engine error in either casing', () => {
    const err = new ApiError(
      'x',
      422,
      ['INVENTORY_QTY_BELOW_ZERO'],
      {},
      {
        INVENTORY_QTY_BELOW_ZERO: [{ item_id: 2, quantity_on_hand: 1, quantity_change: -4 }],
      },
    );
    expect(belowZeroLines(err)).toEqual([{ itemId: '2', quantityOnHand: 1, quantityChange: -4 }]);
    const dated = new ApiError(
      'x',
      422,
      ['INVENTORY_QTY_BELOW_ZERO'],
      {},
      {
        INVENTORY_QTY_BELOW_ZERO: [
          {
            item_id: 2,
            quantity_on_hand: 10,
            quantity_change: -3,
            quantity_available: 0,
            date: '2026-12-01',
          },
        ],
      },
    );
    expect(belowZeroLines(dated)).toEqual([
      { itemId: '2', quantityOnHand: 10, quantityChange: -3, quantityAvailable: 0, date: '2026-12-01' },
    ]);
    expect(belowZeroLines(new Error('x'))).toEqual([]);
  });

  it('keeps sample adjustments in memory and voids them', async () => {
    const { ids } = await sampleAdjustments.create(
      {
        date: '2026-12-01',
        referenceNo: 'S-1',
        adjustmentAccountId: '7',
        memo: '',
        lines: [{ itemId: '1', quantityChange: 2, unitCost: 300 }],
      },
      'k',
    );
    const saved = await sampleAdjustments.get(ids[0]!);
    expect(saved).toMatchObject({ quantityChange: 2, unitCost: 300, value: 600, status: 'posted' });
    await sampleAdjustments.void(ids[0]!);
    expect((await sampleAdjustments.get(ids[0]!)).status).toBe('voided');
  });
});
