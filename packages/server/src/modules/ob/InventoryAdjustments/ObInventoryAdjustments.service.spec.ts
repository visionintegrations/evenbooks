import { ServiceError } from '@/modules/Items/ServiceError';
import {
  ObInventoryAdjustmentsService,
  availableFromDate,
} from './ObInventoryAdjustments.service';
import { InventoryAdjustmentClosingDateSubscriber } from './InventoryAdjustmentClosingDate.subscriber';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ObCreateInventoryAdjustmentDto } from './dtos/ObInventoryAdjustment.dto';

const TRX = { id: 'trx' } as any;

const item = (over: Record<string, any> = {}) => ({
  id: 7,
  name: 'Shelf bracket',
  type: 'inventory',
  costPrice: 5,
  quantityOnHand: 10,
  ...over,
});

/** Stock history consistent with quantityOnHand: one stock-in on 2026-12-01. */
const historyOf = (items: any[]) =>
  items
    .filter((i) => Number(i.quantityOnHand) > 0)
    .map((i) => ({
      itemId: i.id,
      date: '2026-12-01',
      direction: 'IN',
      quantity: i.quantityOnHand,
    }));

function setup(
  items = [item()],
  account: any = { id: 50, accountType: 'cost-of-goods-sold' },
  history: any[] = historyOf(items),
) {
  let nextId = 100;
  const quick = {
    createQuickAdjustment: jest.fn(async (..._args: any[]) => ({
      id: nextId++,
    })),
  };
  const uow = {
    withTransaction: jest.fn(async (fn: any, outer?: any) => fn(outer ?? TRX)),
  };
  const forUpdate = jest.fn(async () => items);
  const whereIn = jest.fn(() => ({ forUpdate }));
  const itemModel = () => ({ query: jest.fn(() => ({ whereIn })) });
  const findById = jest.fn(async () => account);
  const accountModel = () => ({ query: jest.fn(() => ({ findById })) });
  const lockingGuard = {
    transactionsLockingGuard: jest.fn(async (..._args: any[]) => undefined),
  };
  const historyQuery = jest.fn((..._args: any[]) => ({
    whereIn: jest.fn((_col: string, ids: number[]) => ({
      select: jest.fn(async () =>
        history.filter((h) => ids.includes(Number(h.itemId))),
      ),
    })),
  }));
  const inventoryTransactionModel = () => ({ query: historyQuery });
  const service = new ObInventoryAdjustmentsService(
    quick as any,
    uow as any,
    itemModel as any,
    accountModel as any,
    lockingGuard as any,
    inventoryTransactionModel as any,
  );
  return {
    service,
    quick,
    uow,
    forUpdate,
    whereIn,
    lockingGuard,
    historyQuery,
  };
}

const dto = (lines: any[], over: Record<string, any> = {}) => ({
  date: '2026-12-10',
  adjustmentAccountId: 50,
  referenceNo: 'ADJ-1',
  memo: 'Year-end count',
  lines,
  ...over,
});

async function errorOf(p: Promise<unknown>): Promise<ServiceError> {
  try {
    await p;
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error('expected a ServiceError');
}

describe('ObInventoryAdjustmentsService (P8 multi-line adjustment)', () => {
  it('maps the sign to the engine type and posts every line published, in one transaction', async () => {
    const { service, quick, uow } = setup([
      item(),
      item({ id: 8, costPrice: 2.5 }),
    ]);
    const res = await service.create(
      dto([
        { itemId: 7, quantityChange: '-3' },
        { itemId: 8, quantityChange: 4, unitCost: '2.75' },
      ]),
    );

    expect(res).toEqual({ ids: [100, 101] });
    expect(uow.withTransaction).toHaveBeenCalledTimes(1);
    expect(quick.createQuickAdjustment).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'decrement',
        itemId: 7,
        quantity: 3,
        publish: true,
        adjustmentAccountId: 50,
        referenceNo: 'ADJ-1',
        reason: 'Year-end count',
        date: '2026-12-10',
      }),
      TRX,
    );
    expect(quick.createQuickAdjustment.mock.calls[0][0]).not.toHaveProperty(
      'cost',
    );
    expect(quick.createQuickAdjustment).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ type: 'increment', quantity: 4, cost: 2.75 }),
      TRX,
    );
  });

  it('prefills an increase with the purchase cost and defaults the reason', async () => {
    const { service, quick } = setup();
    await service.create(
      dto([{ itemId: 7, quantityChange: 10 }], { memo: undefined }),
    );
    expect(quick.createQuickAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'increment',
        cost: 5,
        reason: 'Quantity adjustment',
      }),
      TRX,
    );
  });

  it('runs inside the idempotency transaction when one is given', async () => {
    const { service, quick, uow } = setup();
    const outer = { id: 'outer' } as any;
    await service.create(dto([{ itemId: 7, quantityChange: 1 }]), outer);
    expect(uow.withTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      outer,
    );
    expect(quick.createQuickAdjustment.mock.calls[0][1]).toBe(outer);
  });

  it('reads the items FOR UPDATE inside the transaction', async () => {
    const { service, whereIn, forUpdate } = setup();
    await service.create(dto([{ itemId: 7, quantityChange: -1 }]));
    expect(whereIn).toHaveBeenCalledWith('id', [7]);
    expect(forUpdate).toHaveBeenCalled();
  });

  it('propagates a failing second line so the whole transaction rolls back', async () => {
    const { service, quick } = setup([item(), item({ id: 8 })]);
    quick.createQuickAdjustment
      .mockResolvedValueOnce({ id: 1 })
      .mockRejectedValueOnce(new ServiceError('ITEM_SHOULD_BE_INVENTORY_TYPE'));
    const err = await errorOf(
      service.create(
        dto([
          { itemId: 7, quantityChange: 1 },
          { itemId: 8, quantityChange: 1 },
        ]),
      ),
    );
    expect(err.errorType).toBe('ITEM_SHOULD_BE_INVENTORY_TYPE');
    expect(quick.createQuickAdjustment.mock.calls[0][1]).toBe(TRX);
    expect(quick.createQuickAdjustment.mock.calls[1][1]).toBe(TRX);
  });

  it('blocks a quantity below zero with 422 and posts nothing', async () => {
    const { service, quick } = setup([item({ quantityOnHand: 2 })]);
    const err = await errorOf(
      service.create(dto([{ itemId: 7, quantityChange: -3 }])),
    );
    expect(err.errorType).toBe('INVENTORY_QTY_BELOW_ZERO');
    expect(err.getStatus()).toBe(422);
    expect(err.payload).toEqual([
      {
        item_id: 7,
        quantity_on_hand: 2,
        quantity_change: -3,
        quantity_available: 2,
        date: '2026-12-10',
      },
    ]);
    expect(quick.createQuickAdjustment).not.toHaveBeenCalled();
  });

  it('allows a decrease to exactly zero', async () => {
    const { service, quick } = setup([item({ quantityOnHand: 3 })]);
    await service.create(dto([{ itemId: 7, quantityChange: -3 }]));
    expect(quick.createQuickAdjustment).toHaveBeenCalledTimes(1);
  });

  it('rejects an increase with no cost', async () => {
    const { service } = setup([item({ costPrice: 0 })]);
    const err = await errorOf(
      service.create(dto([{ itemId: 7, quantityChange: 2 }])),
    );
    expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_COST_REQUIRED');
    const err2 = await errorOf(
      service.create(dto([{ itemId: 7, quantityChange: 2, unitCost: '0' }])),
    );
    expect(err2.errorType).toBe('INVENTORY_ADJUSTMENT_COST_REQUIRED');
  });

  it.each([
    ['no lines', []],
    ['zero change', [{ itemId: 7, quantityChange: 0 }]],
    ['fractional change', [{ itemId: 7, quantityChange: '1.5' }]],
    ['non-numeric change', [{ itemId: 7, quantityChange: 'abc' }]],
    ['a change above 1,000,000', [{ itemId: 7, quantityChange: 1000001 }]],
    ['a decrease above 1,000,000', [{ itemId: 7, quantityChange: '-1000001' }]],
    ['negative unit cost', [{ itemId: 7, quantityChange: 1, unitCost: -1 }]],
    [
      'unit cost with 3 decimals',
      [{ itemId: 7, quantityChange: 1, unitCost: '1.005' }],
    ],
  ])('rejects %s', async (_label, lines) => {
    const { service, quick } = setup();
    const err = await errorOf(service.create(dto(lines)));
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.getStatus()).toBe(400);
    expect(quick.createQuickAdjustment).not.toHaveBeenCalled();
  });

  it('rejects more than 100 lines', async () => {
    const { service } = setup();
    const lines = Array.from({ length: 101 }, (_, i) => ({
      itemId: i + 1,
      quantityChange: 1,
    }));
    const err = await errorOf(service.create(dto(lines)));
    expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_TOO_MANY_LINES');
  });

  it('rejects the same product twice', async () => {
    const { service } = setup();
    const err = await errorOf(
      service.create(
        dto([
          { itemId: 7, quantityChange: 1 },
          { itemId: 7, quantityChange: -1 },
        ]),
      ),
    );
    expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_DUPLICATE_ITEM');
  });

  it('rejects a product that is not an inventory product, or does not exist', async () => {
    const { service } = setup([item({ type: 'service' })]);
    const err = await errorOf(
      service.create(dto([{ itemId: 7, quantityChange: 1 }])),
    );
    expect(err.errorType).toBe('ITEM_SHOULD_BE_INVENTORY_TYPE');

    const missing = setup([]);
    const err2 = await errorOf(
      missing.service.create(dto([{ itemId: 7, quantityChange: 1 }])),
    );
    expect(err2.errorType).toBe('ITEM_NOT_FOUND');
  });

  it('rejects an unknown adjustment account', async () => {
    const { service } = setup([item()], null);
    const err = await errorOf(
      service.create(dto([{ itemId: 7, quantityChange: 1 }])),
    );
    expect(err.errorType).toBe('ADJUSTMENT_ACCOUNT_NOT_FOUND');
  });
});

describe('ObInventoryAdjustmentsService closing date (A1)', () => {
  it('checks the closing date for the adjustment date before posting, inside the transaction', async () => {
    const { service, quick, lockingGuard } = setup();
    await service.create(dto([{ itemId: 7, quantityChange: -1 }]));
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-12-10',
      'financial',
    );
    expect(
      lockingGuard.transactionsLockingGuard.mock.invocationCallOrder[0],
    ).toBeLessThan(quick.createQuickAdjustment.mock.invocationCallOrder[0]);
  });

  it('creates nothing when the date is locked (the guard error propagates)', async () => {
    const { service, quick, lockingGuard } = setup();
    lockingGuard.transactionsLockingGuard.mockRejectedValueOnce(
      new ServiceError('CLOSING_DATE_WARNING', 'locked', undefined, 400),
    );
    const err = await errorOf(
      service.create(dto([{ itemId: 7, quantityChange: 1 }])),
    );
    expect(err.errorType).toBe('CLOSING_DATE_WARNING');
    expect(err.getStatus()).toBe(400);
    expect(quick.createQuickAdjustment).not.toHaveBeenCalled();
  });

  it('refuses a date with a time or offset (400) before checking or posting anything', async () => {
    const { service, quick, lockingGuard } = setup();
    const err = await errorOf(
      service.create(
        dto([{ itemId: 7, quantityChange: 1 }], {
          date: '2026-12-01T23:00:00-05:00',
        }),
      ),
    );
    expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_DATE_INVALID');
    expect(err.getStatus()).toBe(400);
    expect(lockingGuard.transactionsLockingGuard).not.toHaveBeenCalled();
    expect(quick.createQuickAdjustment).not.toHaveBeenCalled();
  });

  it('refuses a YYYY-MM-DD string that is not a real day (400) before checking or posting anything', async () => {
    for (const date of ['2026-02-31', '2026-13-01']) {
      const { service, quick, lockingGuard } = setup();
      const err = await errorOf(
        service.create(dto([{ itemId: 7, quantityChange: 1 }], { date })),
      );
      expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_DATE_INVALID');
      expect(err.getStatus()).toBe(400);
      expect(lockingGuard.transactionsLockingGuard).not.toHaveBeenCalled();
      expect(quick.createQuickAdjustment).not.toHaveBeenCalled();
    }
  });

  it('the DTO accepts only a plain YYYY-MM-DD date', async () => {
    const make = (date: string) =>
      plainToInstance(ObCreateInventoryAdjustmentDto, {
        date,
        adjustmentAccountId: 50,
        lines: [{ itemId: 7, quantityChange: 1 }],
      });
    expect(await validate(make('2026-12-01'))).toHaveLength(0);
    const errors = await validate(make('2026-12-01T23:00:00-05:00'));
    expect(errors.map((e) => e.property)).toContain('date');
    const impossible = await validate(make('2026-02-31'));
    expect(impossible.map((e) => e.property)).toContain('date');
  });

  it('marks each line so the upstream onQuickCreating guard does not check it again', async () => {
    const guard2 = { transactionsLockingGuard: jest.fn(async () => undefined) };
    const subscriber = new InventoryAdjustmentClosingDateSubscriber(
      guard2 as any,
    );
    const { service, quick } = setup();
    await service.create(dto([{ itemId: 7, quantityChange: 1 }]));
    await subscriber.onQuickCreating({
      quickAdjustmentDTO: quick.createQuickAdjustment.mock.calls[0][0],
      trx: TRX,
    });
    expect(guard2.transactionsLockingGuard).not.toHaveBeenCalled();
  });

  it('checks the lock once for the whole form (lines share the date)', async () => {
    const { service, lockingGuard } = setup([item(), item({ id: 8 })]);
    await service.create(
      dto([
        { itemId: 7, quantityChange: 1 },
        { itemId: 8, quantityChange: -1 },
      ]),
    );
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledTimes(1);
  });
});

describe('ObInventoryAdjustmentsService backdated decreases', () => {
  it('rejects a decrease dated before the first stock-in', async () => {
    const { service, quick } = setup(
      [item({ quantityOnHand: 10 })],
      undefined,
      [{ itemId: 7, date: '2026-12-05', direction: 'IN', quantity: 10 }],
    );
    const err = await errorOf(
      service.create(
        dto([{ itemId: 7, quantityChange: -3 }], { date: '2026-12-01' }),
      ),
    );
    expect(err.errorType).toBe('INVENTORY_QTY_BELOW_ZERO');
    expect(err.getStatus()).toBe(422);
    expect(err.payload).toEqual([
      {
        item_id: 7,
        quantity_on_hand: 10,
        quantity_change: -3,
        quantity_available: 0,
        date: '2026-12-01',
      },
    ]);
    expect(quick.createQuickAdjustment).not.toHaveBeenCalled();
  });

  it('rejects a backdated decrease that would drive a later day below zero', async () => {
    // 10 in on 12-01, 8 sold on 12-08: only 2 can leave on 12-05 even though 10 were on hand that day.
    const { service } = setup([item({ quantityOnHand: 2 })], undefined, [
      { itemId: 7, date: '2026-12-01', direction: 'IN', quantity: 10 },
      { itemId: 7, date: '2026-12-08', direction: 'OUT', quantity: 8 },
    ]);
    const err = await errorOf(
      service.create(
        dto([{ itemId: 7, quantityChange: -3 }], { date: '2026-12-05' }),
      ),
    );
    expect(err.errorType).toBe('INVENTORY_QTY_BELOW_ZERO');
  });

  it('allows a backdated decrease covered by stock on that date and after', async () => {
    const { service, quick, historyQuery } = setup(
      [item({ quantityOnHand: 10 })],
      undefined,
      [
        { itemId: 7, date: '2026-12-01', direction: 'IN', quantity: 6 },
        { itemId: 7, date: '2026-12-09', direction: 'IN', quantity: 4 },
      ],
    );
    await service.create(
      dto([{ itemId: 7, quantityChange: -6 }], { date: '2026-12-05' }),
    );
    expect(quick.createQuickAdjustment).toHaveBeenCalledTimes(1);
    expect(historyQuery).toHaveBeenCalledWith(TRX);
  });

  it('does not read stock history for increases only', async () => {
    const { service, historyQuery } = setup();
    await service.create(dto([{ itemId: 7, quantityChange: 2 }]));
    expect(historyQuery).not.toHaveBeenCalled();
  });
});

describe('availableFromDate', () => {
  const t = (date: string, direction: string, quantity: number) => ({
    itemId: 7,
    date,
    direction,
    quantity,
  });

  it('is 0 with no history and the balance at the end of the day otherwise', () => {
    expect(availableFromDate([], '2026-12-10')).toBe(0);
    expect(
      availableFromDate(
        [t('2026-12-01', 'IN', 5), t('2026-12-10', 'IN', 2)],
        '2026-12-10',
      ),
    ).toBe(7);
  });

  it('is the lowest end-of-day balance from the date on', () => {
    const h = [
      t('2026-12-01', 'IN', 10),
      t('2026-12-03', 'OUT', 4),
      t('2026-12-06', 'OUT', 5),
      t('2026-12-09', 'IN', 20),
    ];
    expect(availableFromDate(h, '2026-12-02')).toBe(1);
    expect(availableFromDate(h, '2026-12-07')).toBe(1);
    expect(availableFromDate(h, '2026-12-09')).toBe(21);
    expect(availableFromDate(h, '2026-11-30')).toBe(0);
  });

  it('accepts Date objects', () => {
    expect(
      availableFromDate(
        [
          {
            itemId: 7,
            date: new Date(2026, 11, 1),
            direction: 'IN',
            quantity: 3,
          },
        ],
        '2026-12-01',
      ),
    ).toBe(3);
  });
});
