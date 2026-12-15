import { ServiceError } from '@/modules/Items/ServiceError';
import { ObInventoryAdjustmentsService } from './ObInventoryAdjustments.service';

const TRX = { id: 'trx' } as any;

const item = (over: Record<string, any> = {}) => ({
  id: 7,
  name: 'Shelf bracket',
  type: 'inventory',
  costPrice: 5,
  quantityOnHand: 10,
  ...over,
});

function setup(
  items = [item()],
  account: any = { id: 50, accountType: 'cost-of-goods-sold' },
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
  const service = new ObInventoryAdjustmentsService(
    quick as any,
    uow as any,
    itemModel as any,
    accountModel as any,
  );
  return { service, quick, uow, forUpdate, whereIn };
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
      { item_id: 7, quantity_on_hand: 2, quantity_change: -3 },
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
