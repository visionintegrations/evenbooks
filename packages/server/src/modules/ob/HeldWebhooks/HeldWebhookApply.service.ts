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
/** The refund of a payment that was posted on a day that has not come. */
export const PAYMENT_DATED_IN_FUTURE = 'PAYMENT_DATED_IN_FUTURE';

/** The payment events that post, on a date that the closing date can move. */
const POSTING_EVENTS = ['payment.succeeded', 'refund.succeeded'];

/**
 * Applies one held event the way its webhook does. Applying a payment event
 * twice is safe: the company's own database records it with its posting.
 *
 * Nothing is posted on a future date. While the closing date or a lock leaves no
 * open day up to today, or the payment of a refund is dated later than today,
 * applying fails, and the retries apply it once that day comes.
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
        await this.postingDay(event.paidAt);
      }
      await this.settlement.settleEvent(
        provider,
        intentId,
        event,
        payloadSha256,
        (paidAt, notBefore) => this.postingDay(paidAt, { notBefore }),
      );
    } else if (held.source === HELD_STRIPE_CHECKOUT_SOURCE) {
      await this.stripeWebhooks.actAsActiveUser(tenant);
      const paidAt = new Date(held.occurredAt).toISOString();
      const { date } = await this.postingDay(paidAt, { sales: true });
      await this.stripeWebhooks.postCheckoutPayment(
        payload as StripeCheckoutPayment,
        date,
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

  /**
   * The day it was paid, or `notBefore` if that is later, or the first open day
   * after it. Throws while that day has not come in the company's time zone.
   */
  private async postingDay(
    paidAt: string,
    { notBefore = '', sales = false } = {},
  ): Promise<{ date: string; originalDate: string | null }> {
    const meta = await this.tenancyContext.getTenantMetadata();
    const dayOf = (at: string) => postingDate(at, meta?.timezone, null).date;
    const paidDay = dayOf(paidAt);
    const today = dayOf(new Date().toISOString());
    if (notBefore > today) {
      throw new ServiceError(
        PAYMENT_DATED_IN_FUTURE,
        `The payment is dated ${notBefore}.`,
      );
    }
    const from = notBefore > paidDay ? notBefore : paidDay;
    const date = await this.firstOpenDay(from, sales);
    if (date > today) {
      throw new ServiceError(
        BOOKS_CLOSED_THROUGH_TODAY,
        `The books have no open day before ${date}.`,
      );
    }
    return { date, originalDate: date === paidDay ? null : paidDay };
  }

  /** The first day from `day` on that the closing date, and the lock on sales, allow. */
  private async firstOpenDay(day: string, sales: boolean): Promise<string> {
    const { All, Sales } = TransactionsLockingGroup;
    const groups: TransactionsLockingGroup[] = [];
    // The closing date is the engine's lock of everything, with its open period.
    const { closingDate } = await this.closingDate.getClosingDate();
    if (closingDate) groups.push(All);
    if (sales) {
      const type = await this.lockingRepo.getTransactionsLockingType();
      groups.push(type === All ? All : Sales);
    }
    let open = day;
    let from: string;
    do {
      from = open;
      for (const group of groups) {
        open = await this.firstUnlockedDay(open, group);
      }
    } while (open !== from);
    return open;
  }

  /**
   * The first day from `day` on that one engine lock allows. A lock can only end
   * at the start of its open period or after its last day.
   */
  private async firstUnlockedDay(
    day: string,
    group: TransactionsLockingGroup,
  ): Promise<string> {
    if (!(await this.lockingGuard.isTransactionsLocking(day, group))) {
      return day;
    }
    const { lockToDate, unlockFromDate } =
      await this.lockingRepo.getTransactionsLocking(group);
    const lockEnds = moment(lockToDate).add(1, 'day').format('YYYY-MM-DD');
    const opensAt =
      unlockFromDate && moment(unlockFromDate).format('YYYY-MM-DD');
    if (
      opensAt &&
      opensAt > day &&
      opensAt < lockEnds &&
      !(await this.lockingGuard.isTransactionsLocking(opensAt, group))
    ) {
      return opensAt;
    }
    return lockEnds;
  }
}
