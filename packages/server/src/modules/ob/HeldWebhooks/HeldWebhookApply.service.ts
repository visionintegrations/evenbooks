import { Injectable } from '@nestjs/common';
import * as moment from 'moment';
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

/**
 * Applies one held event the way its webhook does. Applying a payment event
 * twice is safe: the company's own database records it with its posting.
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
    const meta = await this.tenancyContext.getTenantMetadata();
    const { closingDate } = await this.closingDate.getClosingDate();
    const paidAt = new Date(occurredAt).toISOString();
    const { date } = postingDate(paidAt, meta?.timezone, closingDate);
    return this.firstUnlockedDay(date);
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
