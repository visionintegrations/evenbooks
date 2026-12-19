import { EventEmitter2 } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { ComputeItemCostProcessor } from '@/modules/InventoryCost/processors/ComputeItemCost.processor';
import { ComputeItemCostJobRetry } from '@/modules/InventoryCost/types/InventoryCost.types';
import { InventoryCostNotificationsSubscriber } from '@/modules/Notifications/subscribers/InventoryCostNotifications.subscriber';

// The test has no request scope to enter.
jest.mock('nestjs-cls', () => ({
  ...jest.requireActual('nestjs-cls'),
  UseCls: () => () => undefined,
}));

const FAILURE = new Error('The cost writer failed.');

describe('item cost job', () => {
  const data = {
    itemId: 7,
    startingDate: '2026-01-05T00:00:00.000Z',
    organizationId: 'org-1',
    userId: 3,
  };
  const eventPayload = {
    itemId: 7,
    startingDate: new Date(data.startingDate),
    organizationId: 'org-1',
    userId: 3,
  };

  let computeItemCost: jest.Mock;
  let markItemsCostComputeRunning: jest.Mock;
  let emitAsync: jest.Mock;
  let processor: ComputeItemCostProcessor;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    computeItemCost = jest.fn().mockRejectedValue(FAILURE);
    markItemsCostComputeRunning = jest.fn().mockResolvedValue(undefined);
    emitAsync = jest.fn().mockResolvedValue([]);
    processor = new ComputeItemCostProcessor(
      { computeItemCost, markItemsCostComputeRunning } as any,
      { set: jest.fn() } as any,
      { emitAsync } as unknown as EventEmitter2,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  const run = (attemptsMade: number, opts: any = ComputeItemCostJobRetry) =>
    processor.process({ id: 'job-1', data, attemptsMade, opts } as any);

  it.each([0, 1])(
    'attempt after %i failures: fails without a notice, the cost stays marked as running',
    async (attemptsMade) => {
      await expect(run(attemptsMade)).rejects.toBe(FAILURE);
      expect(markItemsCostComputeRunning).not.toHaveBeenCalled();
      expect(emitAsync).not.toHaveBeenCalled();
    },
  );

  it('last attempt: resets the running mark and reports the failure once', async () => {
    await expect(run(2)).rejects.toBe(FAILURE);
    expect(markItemsCostComputeRunning).toHaveBeenCalledTimes(1);
    expect(markItemsCostComputeRunning).toHaveBeenCalledWith(false);
    expect(emitAsync).toHaveBeenCalledTimes(1);
    expect(emitAsync).toHaveBeenCalledWith(
      events.inventory.onComputeItemCostJobFailed,
      eventPayload,
    );
  });

  it('a job without retries reports its first failure', async () => {
    await expect(run(0, {})).rejects.toBe(FAILURE);
    expect(emitAsync).toHaveBeenCalledWith(
      events.inventory.onComputeItemCostJobFailed,
      eventPayload,
    );
  });

  it('last attempt: still reports the failure when the mark cannot be reset', async () => {
    markItemsCostComputeRunning.mockRejectedValue(new Error('No database.'));
    await expect(run(2)).rejects.toBe(FAILURE);
    expect(emitAsync).toHaveBeenCalledTimes(1);
  });

  it('a failed cost entries writer fails the job', async () => {
    computeItemCost.mockResolvedValue(undefined);
    emitAsync.mockRejectedValueOnce(FAILURE);
    await expect(run(2)).rejects.toBe(FAILURE);
    expect(emitAsync.mock.calls.map(([event]) => event)).toEqual([
      events.inventory.onComputeItemCostJobCompleted,
      events.inventory.onComputeItemCostJobFailed,
    ]);
  });

  it('a retry that succeeds reports no failure', async () => {
    computeItemCost.mockResolvedValue(undefined);
    await run(2);
    expect(emitAsync.mock.calls).toEqual([
      [events.inventory.onComputeItemCostJobCompleted, eventPayload],
    ]);
  });
});

describe('item cost job failure notice', () => {
  const payload = {
    itemId: 7,
    userId: 3,
    startingDate: new Date('2026-01-05'),
  } as any;

  it('is stored and pushed to the user who started the job', async () => {
    const notification = { id: 1 };
    const createNotification = jest.fn().mockResolvedValue(notification);
    const emitNotification = jest.fn();
    await new InventoryCostNotificationsSubscriber(
      { createNotification } as any,
      { emitNotification } as any,
    ).handleCostCalculationFailed(payload);

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 3,
        category: 'inventory',
        type: 'error',
        title: 'Cost Calculation Failed',
        message: expect.stringContaining('item #7'),
        metadata: expect.objectContaining({
          itemId: 7,
          event: 'inventory.costCalculationFailed',
        }),
      }),
    );
    expect(emitNotification).toHaveBeenCalledWith(3, notification);
  });

  it('that cannot be stored does not throw', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const emitNotification = jest.fn();
    const subscriber = new InventoryCostNotificationsSubscriber(
      {
        createNotification: jest
          .fn()
          .mockRejectedValue(new Error('No database.')),
      } as any,
      { emitNotification } as any,
    );
    await expect(
      subscriber.handleCostCalculationFailed(payload),
    ).resolves.toBeUndefined();
    expect(emitNotification).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
