import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { HeldWebhookApplyService } from './HeldWebhookApply.service';

const TENANT = { id: 1 } as any;

describe('applying a held provider event', () => {
  const settlement = {
    actAsOrganizationOwner: jest.fn(),
    settleEvent: jest.fn(),
  };
  const stripe = { actAsActiveUser: jest.fn(), postCheckoutPayment: jest.fn() };
  const plaid = { webhooks: jest.fn() };
  const setupPlaidTenant = jest.fn((_item: string, run: () => unknown) =>
    run(),
  );
  let closingDate: string | null;
  let lockingType: string;
  let locks: Record<string, object>;
  const lockingRepo = {
    getTransactionsLockingType: async () => lockingType,
    // Setting the closing date stores a lock of everything through that day.
    getTransactionsLocking: async (group: string) =>
      locks[group] ?? (group === 'all' && closingDate ? lock(closingDate) : {}),
  } as any;
  const service = new HeldWebhookApplyService(
    settlement as any,
    stripe as any,
    { setupPlaidTenant } as any,
    plaid as any,
    {
      getTenantMetadata: async () => ({ timezone: 'America/New_York' }),
    } as any,
    { getClosingDate: async () => ({ closingDate }) } as any,
    new TransactionsLockingGuard(lockingRepo),
    lockingRepo,
  );
  const apply = (source: string, payload: object) =>
    service.apply(TENANT, {
      source,
      payload: JSON.stringify(payload),
      occurredAt: new Date('2026-03-02T03:00:00Z'),
    } as any);

  beforeEach(() => {
    jest.clearAllMocks();
    closingDate = null;
    lockingType = 'partial';
    locks = {};
  });

  it('settles a payment event under its provider', async () => {
    const event = { eventId: 'evt_1' };
    await apply('payments:stripe', {
      intentId: 7,
      event,
      payloadSha256: 'sha',
    });
    expect(settlement.actAsOrganizationOwner).toHaveBeenCalledWith(TENANT);
    expect(settlement.settleEvent).toHaveBeenCalledWith(
      'stripe',
      7,
      event,
      'sha',
      expect.any(Function),
    );
  });

  it('dates a checkout on the day it was paid, or the first open day', async () => {
    const payment = { saleInvoiceId: 4, amountMinor: 1250 };
    await apply('stripe_checkout', payment);
    expect(stripe.postCheckoutPayment).toHaveBeenLastCalledWith(
      payment,
      '2026-03-01',
    );
    closingDate = '2026-03-31';
    await apply('stripe_checkout', payment);
    expect(stripe.postCheckoutPayment).toHaveBeenLastCalledWith(
      payment,
      '2026-04-01',
    );
  });

  const lock = (lockToDate: string, unlock: object = {}) => ({
    isEnabled: true,
    lockToDate,
    unlockFromDate: null,
    unlockToDate: null,
    ...unlock,
  });
  // Paid on 2026-03-01 in the company's time zone.
  it.each([
    ['a sales lock', { sales: lock('2026-03-31') }, {}, '2026-04-01'],
    [
      'a sales lock that ended',
      { sales: lock('2026-02-28') },
      {},
      '2026-03-01',
    ],
    ['a purchases lock', { purchases: lock('2026-03-31') }, {}, '2026-03-01'],
    [
      'a sales lock that is off',
      { sales: { ...lock('2026-03-31'), isEnabled: false } },
      {},
      '2026-03-01',
    ],
    [
      'a lock of everything, which replaces the sales lock',
      { all: lock('2026-03-31'), sales: lock('2026-05-31') },
      { type: 'all' },
      '2026-04-01',
    ],
    [
      'a lock of everything that a later sales lock replaced',
      { all: lock('2026-05-31'), sales: lock('2026-03-31') },
      {},
      '2026-04-01',
    ],
    [
      'the later of the closing date and a sales lock',
      { sales: lock('2026-04-30') },
      { closing: '2026-03-31' },
      '2026-05-01',
    ],
    [
      'the closing date when the sales lock ends first',
      { sales: lock('2026-03-15') },
      { closing: '2026-03-31' },
      '2026-04-01',
    ],
    [
      'the closing date when the sales lock ends between its open period and its end',
      {
        all: lock('2026-03-31', {
          unlockFromDate: '2026-03-10',
          unlockToDate: '2026-03-12',
        }),
        sales: lock('2026-03-20'),
      },
      { closing: '2026-03-31' },
      '2026-04-01',
    ],
    [
      'an open period that starts after the lock ends',
      {
        sales: lock('2026-03-31', {
          unlockFromDate: '2026-05-01',
          unlockToDate: '2026-05-31',
        }),
      },
      {},
      '2026-04-01',
    ],
    [
      'an open period in the lock that starts later',
      {
        sales: lock('2026-03-31', {
          unlockFromDate: '2026-03-10',
          unlockToDate: '2026-03-12',
        }),
      },
      {},
      '2026-03-10',
    ],
    [
      'an open period in the lock that has the day',
      {
        sales: lock('2026-03-31', {
          unlockFromDate: '2026-02-25',
          unlockToDate: '2026-03-12',
        }),
      },
      {},
      '2026-03-01',
    ],
    [
      'an open period in the lock that is over',
      {
        sales: lock('2026-03-31', {
          unlockFromDate: '2026-02-01',
          unlockToDate: '2026-02-12',
        }),
      },
      {},
      '2026-04-01',
    ],
  ])(
    'dates a checkout on the first open day: %s',
    async (_name, active, { type, closing }: any, expected) => {
      locks = active;
      lockingType = type ?? 'partial';
      closingDate = closing ?? null;
      await apply('stripe_checkout', {});
      expect(stripe.postCheckoutPayment).toHaveBeenLastCalledWith({}, expected);
    },
  );

  describe('while the books are closed through today', () => {
    const CLOSED = { errorType: 'BOOKS_CLOSED_THROUGH_TODAY' };
    // Still 2026-03-31 in the company's time zone, and 2026-04-01 in UTC.
    const LAST_CLOSED = new Date('2026-04-01T03:59:00Z');
    const FIRST_OPEN = new Date('2026-04-01T04:00:00Z');
    const paymentEvent = (type: string) =>
      apply('payments:stripe', {
        intentId: 7,
        event: { eventId: 'evt_1', type, paidAt: '2026-03-02T03:00:00Z' },
        payloadSha256: 'sha',
      });

    beforeEach(() => jest.useFakeTimers({ now: LAST_CLOSED }));
    afterEach(() => jest.useRealTimers());

    it.each(['payment.succeeded', 'refund.succeeded'])(
      'keeps a %s until the first open day',
      async (type) => {
        closingDate = '2026-03-31';
        await expect(paymentEvent(type)).rejects.toMatchObject(CLOSED);
        expect(settlement.settleEvent).not.toHaveBeenCalled();
        jest.setSystemTime(FIRST_OPEN);
        await paymentEvent(type);
        expect(settlement.settleEvent).toHaveBeenCalledTimes(1);
      },
    );

    // What the settlement asks for while it posts the event.
    const heldDate = () => settlement.settleEvent.mock.lastCall[4];

    it('keeps a refund until the day of its payment, also when the books are open', async () => {
      await paymentEvent('refund.succeeded');
      const ask = () => heldDate()('2026-03-02T03:00:00Z', '2026-04-01');
      await expect(ask()).rejects.toMatchObject({
        errorType: 'PAYMENT_DATED_IN_FUTURE',
      });
      jest.setSystemTime(FIRST_OPEN);
      await expect(ask()).resolves.toMatchObject({ date: '2026-04-01' });
    });

    it.each([
      ['that starts today', '2026-03-31', '2026-03-31', '2026-03-31'],
      ['that has the day it was paid', '2026-02-20', '2026-03-05', null],
    ])(
      'uses an open period of the closing date %s',
      async (_name, unlockFromDate, unlockToDate, moved) => {
        closingDate = '2026-12-31';
        lockingType = 'all';
        locks = { all: lock(closingDate, { unlockFromDate, unlockToDate }) };
        const day = moved ?? '2026-03-01';
        await paymentEvent('payment.succeeded');
        await expect(heldDate()('2026-03-02T03:00:00Z')).resolves.toEqual({
          date: day,
          originalDate: moved && '2026-03-01',
        });
        await apply('stripe_checkout', {});
        expect(stripe.postCheckoutPayment).toHaveBeenLastCalledWith({}, day);
      },
    );

    it('keeps a payment while the open period of the closing date is over or yet to start', async () => {
      closingDate = '2026-12-31';
      for (const [unlockFromDate, unlockToDate] of [
        ['2026-02-01', '2026-02-12'],
        ['2026-04-01', '2026-04-30'],
      ]) {
        locks = { all: lock(closingDate, { unlockFromDate, unlockToDate }) };
        await expect(paymentEvent('payment.succeeded')).rejects.toMatchObject(
          CLOSED,
        );
      }
    });

    it('still applies an event that posts nothing', async () => {
      closingDate = '2026-12-31';
      await paymentEvent('payment.failed');
      expect(settlement.settleEvent).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the closing date', () => (closingDate = '2026-03-31')],
      ['a sales lock', () => (locks = { sales: lock('2026-03-31') })],
      [
        'a lock whose open period starts later',
        () =>
          (locks = {
            sales: lock('2026-12-31', {
              unlockFromDate: '2026-04-01',
              unlockToDate: '2026-04-30',
            }),
          }),
      ],
    ])(
      'keeps a checkout until the first open day: %s',
      async (_name, close) => {
        close();
        await expect(apply('stripe_checkout', {})).rejects.toMatchObject(
          CLOSED,
        );
        expect(stripe.postCheckoutPayment).not.toHaveBeenCalled();
        jest.setSystemTime(FIRST_OPEN);
        await apply('stripe_checkout', {});
        expect(stripe.postCheckoutPayment).toHaveBeenLastCalledWith(
          {},
          '2026-04-01',
        );
      },
    );
  });

  it('fetches what is new for a bank connection', async () => {
    await apply('plaid', {
      itemId: 'item',
      webhookType: 'TRANSACTIONS',
      webhookCode: 'SYNC_UPDATES_AVAILABLE',
    });
    expect(setupPlaidTenant).toHaveBeenCalledWith('item', expect.any(Function));
    expect(plaid.webhooks).toHaveBeenCalledWith(
      'item',
      'TRANSACTIONS',
      'SYNC_UPDATES_AVAILABLE',
    );
  });

  it('refuses a source it does not know, so the event is kept', async () => {
    await expect(apply('other', {})).rejects.toThrow('Unknown source');
  });
});
