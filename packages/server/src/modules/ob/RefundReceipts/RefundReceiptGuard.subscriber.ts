import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import {
  ICreditNoteDeletingPayload,
  ICreditNoteEditingPayload,
} from '@/modules/CreditNotes/types/CreditNotes.types';
import {
  IRefundCreditNoteCreatingPayload,
  IRefundCreditNoteDeletingPayload,
} from '@/modules/CreditNoteRefunds/types/CreditNoteRefunds.types';
import { IApplyCreditToInvoicesCreatedPayload } from '@/modules/CreditNotesApplyInvoice/types/CreditNoteApplyInvoice.types';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';

export const REFUND_RECEIPT_MANAGED = 'REFUND_RECEIPT_MANAGED';
export const REFUND_RECEIPT_MANAGED_MESSAGE =
  'This is part of a refund receipt. Open the refund receipt instead.';

/** The live refund receipt that owns this credit note or refund, if any. */
export async function liveRefundReceiptOwning(
  knex: Knex | Knex.Transaction,
  by: { creditNoteId?: number; refundCreditNoteId?: number },
): Promise<{ id: number } | undefined> {
  const where: Record<string, unknown> = { voided_at: null };
  if (by.creditNoteId != null) where.credit_note_id = by.creditNoteId;
  else if (by.refundCreditNoteId != null)
    where.refund_credit_note_id = by.refundCreditNoteId;
  else return undefined;
  try {
    return await knex('ob_refund_receipts').where(where).first('id');
  } catch (e) {
    if (isMissingTableError(e)) return undefined;
    throw e;
  }
}

/**
 * Evenbooks P4b (D3): a refund receipt's credit note and refund cannot be changed on their own.
 * Edit, delete, a new refund, deleting the refund and applying the credit to invoices are refused
 * while a live (not voided) refund receipt owns them. The refund receipt's own PATCH writes text
 * columns directly and never fires these events; its void sets `voided_at` first.
 */
@Injectable()
export class RefundReceiptGuardSubscriber {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  private async refuseIfOwned(
    trx: Knex.Transaction | undefined,
    by: { creditNoteId?: number; refundCreditNoteId?: number },
  ): Promise<void> {
    const owner = await liveRefundReceiptOwning(trx ?? this.tenantKnex(), by);
    if (owner) {
      throw new ServiceError(
        REFUND_RECEIPT_MANAGED,
        REFUND_RECEIPT_MANAGED_MESSAGE,
      );
    }
  }

  @OnEvent(events.creditNote.onEditing, { suppressErrors: false })
  async guardEditing({ oldCreditNote, trx }: ICreditNoteEditingPayload) {
    await this.refuseIfOwned(trx, { creditNoteId: oldCreditNote.id });
  }

  @OnEvent(events.creditNote.onDeleting, { suppressErrors: false })
  async guardDeleting({ oldCreditNote, trx }: ICreditNoteDeletingPayload) {
    await this.refuseIfOwned(trx, { creditNoteId: oldCreditNote.id });
  }

  @OnEvent(events.creditNote.onRefundCreating, { suppressErrors: false })
  async guardRefundCreating({
    creditNote,
    trx,
  }: IRefundCreditNoteCreatingPayload) {
    await this.refuseIfOwned(trx, { creditNoteId: creditNote.id });
  }

  @OnEvent(events.creditNote.onRefundDeleting, { suppressErrors: false })
  async guardRefundDeleting({
    refundCreditId,
    trx,
  }: IRefundCreditNoteDeletingPayload) {
    await this.refuseIfOwned(trx, { refundCreditNoteId: refundCreditId });
  }

  /** Emitted inside the apply transaction after the insert: a throw rolls the apply back. */
  @OnEvent(events.creditNote.onApplyToInvoicesCreated, {
    suppressErrors: false,
  })
  async guardApplyToInvoices({
    creditNote,
    trx,
  }: IApplyCreditToInvoicesCreatedPayload) {
    await this.refuseIfOwned(trx, { creditNoteId: creditNote.id });
  }
}
