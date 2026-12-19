import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { RefundedCreditClosingDateSubscriber } from './RefundedCreditClosingDate.subscriber';

const refunds = (dates: string[]) => {
  const query: any = {
    where: jest.fn(() => query),
    select: jest.fn(async () => dates.map((date) => ({ date }))),
  };
  return { query, model: () => ({ query: jest.fn(() => query) }) as any };
};

describe('RefundedCreditClosingDateSubscriber', () => {
  const trx: any = {};
  const setup = (dates: string[], error?: Error) => {
    const guard: any = {
      transactionsLockingGuard: error
        ? jest.fn().mockRejectedValue(error)
        : jest.fn(),
    };
    const { query, model } = refunds(dates);
    const subscriber = new RefundedCreditClosingDateSubscriber(
      guard,
      model,
      model,
    );
    return { subscriber, guard: guard.transactionsLockingGuard, query };
  };

  it('checks the date of every refund of an edited credit note', async () => {
    const { subscriber, guard, query } = setup(['2026-01-31', '2026-02-10']);
    await subscriber.onCreditNoteEditing({
      oldCreditNote: { id: 5 },
      trx,
    } as any);
    expect(query.where).toHaveBeenCalledWith('creditNoteId', 5);
    // A voided refund has no amount and is not rewritten.
    expect(query.where).toHaveBeenCalledWith('amount', '>', 0);
    expect(guard.mock.calls).toEqual([
      ['2026-01-31', TransactionsLockingGroup.Sales],
      ['2026-02-10', TransactionsLockingGroup.Sales],
    ]);
  });

  it('checks the date of every refund of an edited vendor credit', async () => {
    const { subscriber, guard, query } = setup(['2026-01-31']);
    await subscriber.onVendorCreditEditing({
      oldVendorCredit: { id: 6 },
      trx,
    } as any);
    expect(query.where).toHaveBeenCalledWith('vendorCreditId', 6);
    expect(guard.mock.calls).toEqual([
      ['2026-01-31', TransactionsLockingGroup.Purchases],
    ]);
  });

  it('refuses the edit when a refund is in a closed period', async () => {
    const closed = new Error('CLOSING_DATE_WARNING');
    const { subscriber } = setup(['2026-01-31'], closed);
    await expect(
      subscriber.onCreditNoteEditing({ oldCreditNote: { id: 5 }, trx } as any),
    ).rejects.toBe(closed);
    await expect(
      subscriber.onVendorCreditEditing({
        oldVendorCredit: { id: 6 },
        trx,
      } as any),
    ).rejects.toBe(closed);
  });

  it.each(['onCreditNoteEditing', 'onVendorCreditEditing'] as const)(
    '%s lets its error roll the edit back',
    (method) => {
      const [listener] = Reflect.getMetadata(
        'EVENT_LISTENER_METADATA',
        RefundedCreditClosingDateSubscriber.prototype[method],
      );
      expect(listener.options).toEqual({ suppressErrors: false });
    },
  );
});
