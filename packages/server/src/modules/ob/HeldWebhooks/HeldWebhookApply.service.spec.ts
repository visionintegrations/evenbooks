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
  const service = new HeldWebhookApplyService(
    settlement as any,
    stripe as any,
    { setupPlaidTenant } as any,
    plaid as any,
    {
      getTenantMetadata: async () => ({ timezone: 'America/New_York' }),
    } as any,
    { getClosingDate: async () => ({ closingDate }) } as any,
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
