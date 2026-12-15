/**
 * Evenbooks M8 P9b (G22): refuses a bad-debt write-off the engine would otherwise post:
 * a draft invoice, an invoice with no open balance, a date before the invoice date, or an
 * account that is missing, inactive or not an expense account. The closing date / lock check
 * stays with the engine's SalesTransactionLockingGuardSubscriber (same event), and cancelling
 * reverses the rows through ob/Void/UndoActionReversal.subscriber.ts.
 * It also refuses to edit an invoice while it is written off (cancel the write-off first),
 * so the write-off amount and its GL entry can't go stale against a new invoice total.
 */
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as moment from 'moment';
import { events } from '@/common/events/events';
import {
  ISaleInvoiceEditingPayload,
  ISaleInvoiceWriteoffCreatePayload,
} from '@/modules/SaleInvoices/SaleInvoice.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  invoiceEditRefusal,
  WRITEOFF_MESSAGES,
  writeoffRefusal,
} from './WriteoffRules';

@Injectable()
export class WriteoffGuardSubscriber {
  @OnEvent(events.saleInvoice.onWriteoff, { suppressErrors: false })
  async validateWriteoff({
    saleInvoice,
    writeoffDTO,
    trx,
  }: ISaleInvoiceWriteoffCreatePayload) {
    const date = moment(writeoffDTO.date ?? undefined).format('YYYY-MM-DD');
    const account = writeoffDTO.expenseAccountId
      ? await trx('accounts')
          .where('id', writeoffDTO.expenseAccountId)
          .first('id', 'accountType', 'active')
      : undefined;
    const refusal = writeoffRefusal(saleInvoice, date, account);
    if (refusal) {
      throw new ServiceError(refusal, WRITEOFF_MESSAGES[refusal]);
    }
  }

  /** Runs inside the edit transaction, after the engine locked the invoice row. */
  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  async refuseEditWhileWrittenOff({
    oldSaleInvoice,
  }: ISaleInvoiceEditingPayload) {
    const refusal = invoiceEditRefusal(oldSaleInvoice);
    if (refusal) {
      throw new ServiceError(refusal, WRITEOFF_MESSAGES[refusal], {
        id: oldSaleInvoice?.id,
      });
    }
  }
}
