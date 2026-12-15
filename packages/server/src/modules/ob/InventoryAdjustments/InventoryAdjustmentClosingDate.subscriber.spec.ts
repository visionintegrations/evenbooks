import { ServiceError } from '@/modules/Items/ServiceError';
import { formatDateFields } from '@/utils/format-date-fields';
import {
  InventoryAdjustmentClosingDateSubscriber,
  adjustmentDay,
  markClosingDateChecked,
} from './InventoryAdjustmentClosingDate.subscriber';

function setup() {
  const lockingGuard = {
    transactionsLockingGuard: jest.fn(async (..._args: any[]) => undefined),
  };
  const subscriber = new InventoryAdjustmentClosingDateSubscriber(
    lockingGuard as any,
  );
  return { subscriber, lockingGuard };
}

const locked = () =>
  new ServiceError('CLOSING_DATE_WARNING', 'locked', undefined, 400);

async function errorOf(p: Promise<unknown>): Promise<ServiceError> {
  try {
    await p;
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error('expected a ServiceError');
}

describe('InventoryAdjustmentClosingDateSubscriber (A1 on upstream adjustment writes)', () => {
  it('checks the closing date (financial group) of a draft being published', async () => {
    const { subscriber, lockingGuard } = setup();
    await subscriber.onPublishing({
      trx: {} as any,
      oldInventoryAdjustment: { id: 3, date: '2026-12-05' } as any,
    });
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-12-05',
      'financial',
    );
  });

  it('refuses the publish of a draft in a closed period (the guard error propagates)', async () => {
    const { subscriber, lockingGuard } = setup();
    lockingGuard.transactionsLockingGuard.mockRejectedValueOnce(locked());
    const err = await errorOf(
      subscriber.onPublishing({
        trx: {} as any,
        oldInventoryAdjustment: { id: 3, date: '2026-12-05' } as any,
      }),
    );
    expect(err.errorType).toBe('CLOSING_DATE_WARNING');
  });

  it('uses the calendar day of a Date column value', async () => {
    const { subscriber, lockingGuard } = setup();
    await subscriber.onPublishing({
      trx: {} as any,
      oldInventoryAdjustment: { id: 3, date: new Date(2026, 11, 5) } as any,
    });
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-12-05',
      'financial',
    );
  });

  it('checks the closing date of an upstream quick create, draft or published', async () => {
    for (const publish of [false, true]) {
      const { subscriber, lockingGuard } = setup();
      lockingGuard.transactionsLockingGuard.mockRejectedValueOnce(locked());
      const err = await errorOf(
        subscriber.onQuickCreating({
          trx: {} as any,
          quickAdjustmentDTO: { date: '2026-12-05', publish } as any,
        }),
      );
      expect(err.errorType).toBe('CLOSING_DATE_WARNING');
      expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
        '2026-12-05',
        'financial',
      );
    }
  });

  it('guards an offset date string on the day upstream stores (formatDateFields), not its first 10 characters', async () => {
    const { subscriber, lockingGuard } = setup();
    const date = '2026-12-01T23:00:00-05:00';
    const stored = formatDateFields({ date }, ['date']).date;
    await subscriber.onQuickCreating({
      trx: {} as any,
      quickAdjustmentDTO: { date } as any,
    });
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
      stored,
      'financial',
    );
    expect(adjustmentDay(date)).toBe(stored);
  });

  it('fails closed on an adjustment date that is not a real day (400, guard never skipped)', async () => {
    for (const date of ['2026-02-31', 'not a date', undefined]) {
      const { subscriber, lockingGuard } = setup();
      const err = await errorOf(
        subscriber.onQuickCreating({
          trx: {} as any,
          quickAdjustmentDTO: { date } as any,
        }),
      );
      expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_DATE_INVALID');
      expect(err.getStatus()).toBe(400);
      expect(lockingGuard.transactionsLockingGuard).not.toHaveBeenCalled();
    }
    const { subscriber } = setup();
    const err = await errorOf(
      subscriber.onPublishing({
        trx: {} as any,
        oldInventoryAdjustment: { id: 3, date: 'Invalid date' } as any,
      }),
    );
    expect(err.errorType).toBe('INVENTORY_ADJUSTMENT_DATE_INVALID');
  });

  it('does not check again a line of the ob multi-line create (it checked once for the form)', async () => {
    const { subscriber, lockingGuard } = setup();
    const dto = markClosingDateChecked({ date: '2026-12-05' } as any);
    await subscriber.onQuickCreating({
      trx: {} as any,
      quickAdjustmentDTO: dto,
    });
    expect(lockingGuard.transactionsLockingGuard).not.toHaveBeenCalled();
  });
});
