import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { RefundCreditNote } from '@/modules/CreditNoteRefunds/models/RefundCreditNote';
import { ICreditNoteEditingPayload } from '@/modules/CreditNotes/types/CreditNotes.types';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { IVendorCreditEditingPayload } from '@/modules/VendorCredit/types/VendorCredit.types';
import { RefundVendorCredit } from '@/modules/VendorCreditsRefund/models/RefundVendorCredit';

/**
 * Evenbooks: editing a refunded credit rewrites the cash basis entries of its
 * refunds on their own dates. So the edit also needs those dates to be open, not
 * only the date of the credit, which the engine checks.
 */
@Injectable()
export class RefundedCreditClosingDateSubscriber {
  constructor(
    private readonly lockingGuard: TransactionsLockingGuard,

    @Inject(RefundCreditNote.name)
    private readonly refundCreditNoteModel: TenantModelProxy<
      typeof RefundCreditNote
    >,

    @Inject(RefundVendorCredit.name)
    private readonly refundVendorCreditModel: TenantModelProxy<
      typeof RefundVendorCredit
    >,
  ) {}

  @OnEvent(events.creditNote.onEditing, { suppressErrors: false })
  async onCreditNoteEditing({ oldCreditNote, trx }: ICreditNoteEditingPayload) {
    // A voided refund has no amount, and its entries stay.
    const refunds = await this.refundCreditNoteModel()
      .query(trx)
      .where('creditNoteId', oldCreditNote.id)
      .where('amount', '>', 0)
      .select('date');
    await this.assertOpen(refunds, TransactionsLockingGroup.Sales);
  }

  @OnEvent(events.vendorCredit.onEditing, { suppressErrors: false })
  async onVendorCreditEditing({
    oldVendorCredit,
    trx,
  }: IVendorCreditEditingPayload) {
    const refunds = await this.refundVendorCreditModel()
      .query(trx)
      .where('vendorCreditId', oldVendorCredit.id)
      .where('amount', '>', 0)
      .select('date');
    await this.assertOpen(refunds, TransactionsLockingGroup.Purchases);
  }

  private async assertOpen(
    refunds: { date: Date | string }[],
    group: TransactionsLockingGroup,
  ) {
    for (const { date } of refunds) {
      await this.lockingGuard.transactionsLockingGuard(date, group);
    }
  }
}
