import { Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PlaidApplication } from '@/modules/BankingPlaid/PlaidApplication';
import { SetupPlaidItemTenantService } from '@/modules/BankingPlaid/command/SetupPlaidItemTenant.service';
import {
  HELD_PLAID_SOURCE,
  HeldPlaidWebhook,
} from '@/modules/BankingPlaid/types/BankingPlaid.types';
import {
  HELD_STRIPE_CHECKOUT_SOURCE,
  StripeCheckoutPayment,
  StripeWebhooksSubscriber,
} from '@/modules/StripePayment/subscribers/StripeWebhooksSubscriber';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { ClosingDateService } from '@/modules/ob/BooksClosing/ClosingDate.service';
import { postingDate } from '@/modules/ob/Payments/Payments.rules';
import {
  HELD_PAYMENT_SOURCE,
  HeldPaymentEvent,
  PaymentSettlementService,
} from '@/modules/ob/Payments/PaymentSettlement.service';
import { ObHeldWebhook } from '@/modules/ob/TenantSuspension/models/ObHeldWebhook.model';

/** Stored as the reason of the failure, see `HeldWebhooksService.recordFailure`. */
export const BOOKS_CLOSED_THROUGH_TODAY = 'BOOKS_CLOSED_THROUGH_TODAY';

/** The payment events that post, on a date that the closing date can move. */
const POSTING_EVENTS = ['payment.succeeded', 'refund.succeeded'];

/**
 * Applies one held event the way its webhook does. Applying a payment event
 * twice is safe: the company's own database records it with its posting.
 *
 * Nothing is posted on a future date. While the closing date or a lock leaves no
 * open day up to today, applying fails, and the retries apply it once one comes.
 */
@Injectable()
export class HeldWebhookApplyService {
  constructor(
    private readonly settlement: PaymentSettlementService,
    private readonly stripeWebhooks: StripeWebhooksSubscriber,
    private readonly plaidTenant: SetupPlaidItemTenantService,
    private readonly plaid: PlaidApplication,
    private readonly tenancyContext: TenancyContext,
    private readonly closingDate: ClosingDateService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly lockingRepo: TransactionsLockingRepository,
  ) {}

  async apply(tenant: TenantModel, held: ObHeldWebhook): Promise<void> {
    const payload = JSON.parse(held.payload);

    if (held.source.startsWith(HELD_PAYMENT_SOURCE)) {
      const { intentId, event, payloadSha256 } = payload as HeldPaymentEvent;
      const provider = held.source.slice(HELD_PAYMENT_SOURCE.length);
      await this.settlement.actAsOrganizationOwner(tenant);
      if (POSTING_EVENTS.includes(event.type)) {
        await this.openDay(event.paidAt);
      }
      await this.settlement.settleEvent(
        provider,
        intentId,
        event,
        payloadSha256,
      );
    } else if (held.source === HELD_STRIPE_CHECKOUT_SOURCE) {
      await this.stripeWebhooks.actAsActiveUser(tenant);
      await this.stripeWebhooks.postCheckoutPayment(
        payload as StripeCheckoutPayment,
        await this.paymentDate(held.occurredAt),
      );
    } else if (held.source === HELD_PLAID_SOURCE) {
      const { itemId, webhookType, webhookCode } = payload as HeldPlaidWebhook;
      await this.plaidTenant.setupPlaidTenant(itemId, () =>
        this.plaid.webhooks(itemId, webhookType, webhookCode),
      );
    } else {
      throw new Error('Unknown source of a held event');
    }
  }

  /** The day it was paid, or the first open day after it. */
  private async paymentDate(occurredAt: Date): Promise<string> {
    const day = await this.openDay(new Date(occurredAt).toISOString());
    const open = await this.firstUnlockedDay(day);
    await this.assertNotInFuture(open);
    return open;
  }

  /** The day it was paid, or the first day after the closing date. */
  private async openDay(paidAt: string): Promise<string> {
    const meta = await this.tenancyContext.getTenantMetadata();
    const { closingDate } = await this.closingDate.getClosingDate();
    const { date } = postingDate(paidAt, meta?.timezone, closingDate);
    await this.assertNotInFuture(date);
    return date;
  }

  private async assertNotInFuture(day: string): Promise<void> {
    const meta = await this.tenancyContext.getTenantMetadata();
    const now = new Date().toISOString();
    const { date: today } = postingDate(now, meta?.timezone, null);
    if (day > today) {
      throw new ServiceError(
        BOOKS_CLOSED_THROUGH_TODAY,
        `The books have no open day before ${day}.`,
      );
    }
  }

  /**
   * The first day from `day` on that the engine's lock on sales allows. A lock
   * can only end at the start of its open period or after its last day.
   */
  private async firstUnlockedDay(day: string): Promise<string> {
    const { All, Sales } = TransactionsLockingGroup;
    const type = await this.lockingRepo.getTransactionsLockingType();
    const group = type === All ? All : Sales;
    if (!(await this.lockingGuard.isTransactionsLocking(day, group))) {
      return day;
    }
    const { lockToDate, unlockFromDate } =
      await this.lockingRepo.getTransactionsLocking(group);
    const opensAt =
      unlockFromDate && moment(unlockFromDate).format('YYYY-MM-DD');
    if (
      opensAt &&
      opensAt > day &&
      !(await this.lockingGuard.isTransactionsLocking(opensAt, group))
    ) {
      return opensAt;
    }
    return moment(lockToDate).add(1, 'day').format('YYYY-MM-DD');
  }
}
