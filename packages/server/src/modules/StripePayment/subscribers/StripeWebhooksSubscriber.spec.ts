import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import type Stripe from 'stripe';
import { events } from '@/common/events/events';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { CreatePaymentReceiveStripePayment } from '../CreatePaymentReceivedStripePayment';
import { HeldWebhooksService } from '@/modules/ob/TenantSuspension/HeldWebhooks.service';
import { PaymentIntegration } from '../models/PaymentIntegration.model';
import { StripeWebhooksSubscriber } from './StripeWebhooksSubscriber';

describe('Stripe invoice payment checkout webhook', () => {
  const createPaymentReceived = jest.fn();
  const hold = jest.fn();
  const findTenant = jest.fn();
  const checkoutSession = {
    id: 'cs_invoice',
    metadata: { tenantId: '13', saleInvoiceId: '42' },
    amount_total: 1250,
    payment_intent: 'pi_invoice',
  } satisfies Partial<Stripe.Checkout.Session>;

  let module: TestingModule;
  let emitter: EventEmitter2;

  beforeEach(async () => {
    createPaymentReceived.mockReset();
    hold.mockReset().mockResolvedValue(false);
    findTenant.mockReset().mockResolvedValue({ id: 13, organizationId: 'org' });
    const userQuery = {
      findOne: jest.fn().mockReturnThis(),
      modify: jest.fn().mockReturnThis(),
      throwIfNotFound: jest.fn().mockResolvedValue({ id: 7 }),
    };

    module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        StripeWebhooksSubscriber,
        {
          provide: CreatePaymentReceiveStripePayment,
          useValue: { createPaymentReceived },
        },
        { provide: ClsService, useValue: { set: jest.fn() } },
        { provide: SystemUser.name, useValue: { query: () => userQuery } },
        {
          provide: TenantModel.name,
          useValue: { query: () => ({ findOne: findTenant }) },
        },
        { provide: PaymentIntegration.name, useValue: {} },
        { provide: HeldWebhooksService, useValue: { hold } },
      ],
    }).compile();
    await module.init();
    emitter = module.get(EventEmitter2);
  });

  afterEach(async () => {
    await module.close();
  });

  const emitCheckout = (session: Partial<Stripe.Checkout.Session>) =>
    emitter.emitAsync(events.stripeWebhooks.onCheckoutSessionCompleted, {
      event: {
        id: 'evt_invoice',
        created: 1767225600,
        data: { object: session },
      },
    });

  it('passes provider identifiers to the payment write', async () => {
    await emitCheckout(checkoutSession);

    expect(createPaymentReceived).toHaveBeenCalledWith({
      saleInvoiceId: 42,
      paidAmount: 12.5,
      stripeEventId: 'evt_invoice',
      stripeCheckoutSessionId: 'cs_invoice',
      stripePaymentIntentId: 'pi_invoice',
    });
  });

  it('posts nothing for an event that is held', async () => {
    hold.mockResolvedValueOnce(true);
    await emitCheckout(checkoutSession);

    expect(createPaymentReceived).not.toHaveBeenCalled();
    expect(hold).toHaveBeenCalledWith({
      tenantId: 13,
      source: 'stripe_checkout',
      eventId: 'evt_invoice',
      orderKey: 'stripe_checkout:cs_invoice',
      occurredAt: new Date('2026-01-01T00:00:00Z'),
      payload: {
        saleInvoiceId: 42,
        amountMinor: 1250,
        stripeEventId: 'evt_invoice',
        stripeCheckoutSessionId: 'cs_invoice',
        stripePaymentIntentId: 'pi_invoice',
      },
    });
  });

  it('acknowledges an event of a deleted company, and logs its id', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockReturnValue();
    findTenant.mockResolvedValueOnce(undefined);
    await emitCheckout(checkoutSession);

    expect(error.mock.calls).toEqual([
      [expect.stringContaining('evt_invoice is for the deleted company 13.')],
    ]);
    expect(hold).not.toHaveBeenCalled();
    expect(createPaymentReceived).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('answers with the error when the company cannot be read', async () => {
    findTenant.mockRejectedValueOnce(new Error('no database'));
    await expect(emitCheckout(checkoutSession)).rejects.toThrow('no database');
  });

  it('answers with the error when an event cannot be stored', async () => {
    hold.mockRejectedValueOnce(new Error('not stored'));
    await expect(emitCheckout(checkoutSession)).rejects.toThrow('not stored');
    expect(createPaymentReceived).not.toHaveBeenCalled();
  });

  it('propagates payment failures to the webhook controller for retry', async () => {
    createPaymentReceived.mockRejectedValueOnce(
      new Error('Payment write failed'),
    );

    await expect(emitCheckout(checkoutSession)).rejects.toThrow(
      'Payment write failed',
    );
  });
});
