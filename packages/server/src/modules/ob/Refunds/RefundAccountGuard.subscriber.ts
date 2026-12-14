import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { IRefundCreditNoteCreatingPayload } from '@/modules/CreditNoteRefunds/types/CreditNoteRefunds.types';
import { IRefundVendorCreditCreatingPayload } from '@/modules/VendorCreditsRefund/types/VendorCreditRefund.types';
import { UNDEPOSITED_FUNDS_SLUG } from '@/modules/ob/BankDeposits/UndepositedFunds.service';

export const REFUND_ACCOUNT_INVALID = 'REFUND_ACCOUNT_INVALID';
export const REFUND_ACCOUNT_INVALID_MESSAGE =
  'Choose a bank, cash or credit card account.';

/** Account types a refund may come out of, or go into (P4 D6). */
export const REFUND_ACCOUNT_TYPES = ['bank', 'cash', 'credit-card'];

/** True when money can be refunded out of (or into) this account. */
export function isRefundAccount(
  account: { accountType?: string; slug?: string | null } | null | undefined,
): boolean {
  if (!account) return false;
  if (account.slug === UNDEPOSITED_FUNDS_SLUG) return false;
  return REFUND_ACCOUNT_TYPES.includes(String(account.accountType));
}

/**
 * Evenbooks P4b (D6): every refund, credit-note refunds (whose upstream account check is commented
 * out), refund receipts and vendor-credit refunds, moves money out of or into a bank, cash or
 * credit card account only; never Undeposited Funds, A/R or an expense account. Vendor-credit
 * refunds keep upstream's own check first (bank, cash, fixed asset), so there the effective set is
 * bank and cash.
 */
@Injectable()
export class RefundAccountGuardSubscriber {
  private async assertRefundAccount(
    trx: Knex.Transaction,
    accountId: number,
  ): Promise<void> {
    // The tenant knex maps identifiers to snake case and results back to camel case.
    const account = await trx('accounts')
      .where('id', accountId)
      .first('id', 'accountType', 'slug');
    if (!isRefundAccount(account)) {
      throw new ServiceError(
        REFUND_ACCOUNT_INVALID,
        REFUND_ACCOUNT_INVALID_MESSAGE,
      );
    }
  }

  @OnEvent(events.creditNote.onRefundCreating, { suppressErrors: false })
  async guardCreditNoteRefund({
    trx,
    newCreditNoteDTO,
  }: IRefundCreditNoteCreatingPayload) {
    await this.assertRefundAccount(trx, newCreditNoteDTO.fromAccountId);
  }

  @OnEvent(events.vendorCredit.onRefundCreating, { suppressErrors: false })
  async guardVendorCreditRefund({
    trx,
    refundVendorCreditDTO,
  }: IRefundVendorCreditCreatingPayload) {
    await this.assertRefundAccount(trx, refundVendorCreditDTO.depositAccountId);
  }
}
