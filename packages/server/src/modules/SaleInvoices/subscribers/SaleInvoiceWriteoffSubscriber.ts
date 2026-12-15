import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ISaleInvoiceWriteoffCreatePayload } from '../SaleInvoice.types';
import { SaleInvoiceWriteoffGLStorage } from '../commands/writeoff/SaleInvoiceWriteoffGLStorage';
import { events } from '@/common/events/events';

@Injectable()
export class SaleInvoiceWriteoffSubscriber {
  constructor(private readonly writeGLStorage: SaleInvoiceWriteoffGLStorage) {}

  /**
   * Write the written-off sale invoice journal entries.
   * @param {ISaleInvoiceWriteoffCreatePayload}
   */
  // Evenbooks G22: a failed GL write must roll the write-off back, not be logged and swallowed.
  @OnEvent(events.saleInvoice.onWrittenoff, { suppressErrors: false })
  public async writeJournalEntriesOnceWriteoffCreate({
    saleInvoice,
    trx,
  }: ISaleInvoiceWriteoffCreatePayload) {
    await this.writeGLStorage.writeInvoiceWriteoffEntries(saleInvoice.id, trx);
  }

  // Evenbooks C1u: cancelling a write-off reverses its ledger rows instead of deleting them
  // (ob/Void/UndoActionReversal.subscriber.ts).
}
