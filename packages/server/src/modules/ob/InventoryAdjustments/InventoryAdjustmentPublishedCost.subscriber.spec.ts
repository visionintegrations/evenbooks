import { InventoryAdjustmentPublishedCostSubscriber } from './InventoryAdjustmentPublishedCost.subscriber';

const flush = () => new Promise((r) => setImmediate(r));

function setup() {
  const computeCost = {
    scheduleComputeItemCost: jest.fn(async (..._args: any[]) => ({})),
  };
  const subscriber = new InventoryAdjustmentPublishedCostSubscriber(
    computeCost as any,
  );
  return { subscriber, computeCost };
}

const adjustment = (over: Record<string, any> = {}) => ({
  id: 3,
  date: '2026-12-05',
  type: 'decrement',
  publishedAt: '2026-12-14 10:00:00',
  entries: [{ itemId: 7 }],
  ...over,
});

describe('InventoryAdjustmentPublishedCostSubscriber (P8: publish of a draft)', () => {
  it('schedules the item cost job from the adjustment date once the publish commits', async () => {
    const { subscriber, computeCost } = setup();
    let commit: () => void;
    const trx: any = {
      executionPromise: new Promise<void>((r) => (commit = r)),
    };
    await subscriber.onPublished({
      inventoryAdjustmentId: 3,
      inventoryAdjustment: adjustment() as any,
      trx,
    });
    await flush();
    expect(computeCost.scheduleComputeItemCost).not.toHaveBeenCalled();

    commit();
    await flush();
    expect(computeCost.scheduleComputeItemCost).toHaveBeenCalledTimes(1);
    expect(computeCost.scheduleComputeItemCost).toHaveBeenCalledWith(
      7,
      '2026-12-05',
    );
  });

  it('schedules each item once', async () => {
    const { subscriber, computeCost } = setup();
    await subscriber.onPublished({
      inventoryAdjustmentId: 3,
      inventoryAdjustment: adjustment({
        entries: [{ itemId: 7 }, { itemId: 8 }, { itemId: 7 }],
      }) as any,
      trx: undefined,
    });
    await flush();
    expect(
      computeCost.scheduleComputeItemCost.mock.calls.map((c) => c[0]),
    ).toEqual([7, 8]);
  });

  it('does not schedule when the publish rolls back', async () => {
    const { subscriber, computeCost } = setup();
    const trx: any = { executionPromise: Promise.reject(new Error('rb')) };
    trx.executionPromise.catch(() => undefined);
    await subscriber.onPublished({
      inventoryAdjustmentId: 3,
      inventoryAdjustment: adjustment() as any,
      trx,
    });
    await flush();
    expect(computeCost.scheduleComputeItemCost).not.toHaveBeenCalled();
  });

  it('logs, and does not throw, when scheduling fails', async () => {
    const { subscriber, computeCost } = setup();
    computeCost.scheduleComputeItemCost.mockRejectedValueOnce(
      new Error('redis'),
    );
    const error = jest
      .spyOn((subscriber as any).logger, 'error')
      .mockImplementation(() => undefined);
    await subscriber.onPublished({
      inventoryAdjustmentId: 3,
      inventoryAdjustment: adjustment() as any,
      trx: undefined,
    });
    await flush();
    expect(error).toHaveBeenCalled();
  });
});
