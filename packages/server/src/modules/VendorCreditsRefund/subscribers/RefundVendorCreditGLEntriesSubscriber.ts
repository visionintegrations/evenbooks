import { events } from '@/common/events/events';
import { RefundVendorCreditGLEntries } from '../commands/RefundVendorCreditGLEntries';
import {
  IRefundVendorCreditCreatedPayload,
  IRefundVendorCreditDeletedPayload,
} from '../types/VendorCreditRefund.types';
import { IVendorCreditEditedPayload } from '@/modules/VendorCredit/types/VendorCredit.types';
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

@Injectable()
export class RefundVendorCreditGLEntriesSubscriber {
  constructor(
    private readonly refundVendorCreditGLEntries: RefundVendorCreditGLEntries,
  ) {}

  /**
   * Writes refund vendor credit GL entries once the transaction created.
   * @param {IRefundVendorCreditCreatedPayload} payload -
   */
  @OnEvent(events.vendorCredit.onRefundCreated, { suppressErrors: false })
  async writeRefundVendorCreditGLEntriesOnceCreated({
    trx,
    refundVendorCredit,
    vendorCredit: _vendorCredit,
  }: IRefundVendorCreditCreatedPayload) {
    await this.refundVendorCreditGLEntries.createRefundVendorCreditGLEntries(
      refundVendorCredit.id,
      trx,
    );
  }

  /**
   * Reverts refund vendor credit GL entries once the transaction deleted.
   * @param {IRefundVendorCreditDeletedPayload} payload -
   */
  @OnEvent(events.vendorCredit.onRefundDeleted, { suppressErrors: false })
  async revertRefundVendorCreditGLEntriesOnceDeleted({
    trx,
    refundCreditId,
    oldRefundCredit: _oldRefundCredit,
  }: IRefundVendorCreditDeletedPayload) {
    await this.refundVendorCreditGLEntries.revertRefundVendorCreditGLEntries(
      refundCreditId,
      trx,
    );
  }

  /**
   * Evenbooks: rewrites the cash basis entries of the refunds once the refunded
   * vendor credit edited.
   * @param {IVendorCreditEditedPayload} payload -
   */
  @OnEvent(events.vendorCredit.onEdited, { suppressErrors: false })
  async rewriteRefundsCashGLEntriesOnceEdited({
    vendorCredit,
    trx,
  }: IVendorCreditEditedPayload) {
    await this.refundVendorCreditGLEntries.rewriteRefundsCashGLEntries(
      vendorCredit.id,
      trx,
    );
  }
}
