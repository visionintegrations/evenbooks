import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import {
  ISaleInvoiceCreatedPayload,
  ISaleInvoiceCreatingPaylaod,
  ISaleInvoiceEditedPayload,
  ISaleInvoiceDeletingPayload,
  ISaleInvoiceDeliveringPayload,
  ISaleInvoiceEditingPayload,
} from '@/modules/SaleInvoices/SaleInvoice.types';
import {
  IPaymentReceivedCreatingPayload,
  IPaymentReceivedDeletingPayload,
  IPaymentReceivedEditingPayload,
} from '@/modules/PaymentReceived/types/PaymentReceived.types';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
} from '@/modules/ob/Void/Void.events';
import {
  CREDIT_NOTE_REFERENCE,
  PAYMENT_RECEIVED_REFERENCE,
  REFUND_CREDIT_NOTE_REFERENCE,
  SALE_INVOICE_REFERENCE,
  SALE_RECEIPT_REFERENCE,
  SalesTaxPeriodLock,
  TaxHit,
  dtoHits,
  engineDate,
} from './SalesTaxPeriodLock';
import { ymd } from './SalesTax.utils';

const OPTS = { suppressErrors: false };

type Trx = any;
interface ReceiptLike {
  id: number;
  receiptDate?: unknown;
  closedAt?: unknown;
}
interface CreditNoteLike {
  id: number;
  creditNoteDate?: unknown;
  openedAt?: unknown;
}

/**
 * Evenbooks C2: tax return lock. Rejects creating, editing, delivering or deleting a sales
 * document whose sales tax falls (before or after the change) in a filed period of the
 * affected agency. The engine only posts sales tax with a rate from invoices (accrual) and
 * payments received against them (cash), so those are the documents guarded; purchase tax is
 * not part of the liability (see the design note).
 *
 * Invoices are checked twice in the engine's transaction: before the write from the DTO
 * (with `tax_code` resolved like the engine does), and after the write from the saved lines
 * (`onCreated`/`onEdited`), so the lock holds whatever DTO shape set the rate.
 */
@Injectable()
export class SalesTaxPeriodLockSubscriber {
  constructor(private readonly lock: SalesTaxPeriodLock) {}

  @OnEvent(events.saleInvoice.onCreating, OPTS)
  async onInvoiceCreating({
    saleInvoiceDTO,
    trx,
  }: ISaleInvoiceCreatingPaylaod) {
    if (!saleInvoiceDTO?.delivered) return;
    const entries = await this.lock.resolveEntryRates(
      saleInvoiceDTO.entries,
      trx,
    );
    await this.lock.assertOpen(
      dtoHits(entries, saleInvoiceDTO.invoiceDate, 'accrual'),
      trx,
    );
  }

  /** Post-write check: the created invoice's saved lines, on its stored date. */
  @OnEvent(events.saleInvoice.onCreated, OPTS)
  async onInvoiceCreated({ saleInvoice, trx }: ISaleInvoiceCreatedPayload) {
    if (!saleInvoice?.deliveredAt) return;
    await this.lock.assertOpen(
      await this.savedInvoiceHits(saleInvoice, [], trx),
      trx,
    );
  }

  /** Post-write check: the edited invoice's saved lines, on its new date and its payments' dates. */
  @OnEvent(events.saleInvoice.onEdited, OPTS)
  async onInvoiceEdited({ saleInvoice, trx }: ISaleInvoiceEditedPayload) {
    if (!saleInvoice?.deliveredAt) return;
    const cashDates = await this.lock.invoicePaymentDates(saleInvoice.id, trx);
    await this.lock.assertOpen(
      await this.savedInvoiceHits(saleInvoice, cashDates, trx),
      trx,
    );
  }

  @OnEvent(events.saleInvoice.onEditing, OPTS)
  async onInvoiceEditing({
    saleInvoiceDTO,
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceEditingPayload) {
    if (!oldSaleInvoice) return;
    const before = await this.lock.invoicePostedHits(oldSaleInvoice.id, trx);
    const after: TaxHit[] = [];
    if (saleInvoiceDTO?.delivered || oldSaleInvoice.isDelivered) {
      const entries = await this.lock.resolveEntryRates(
        saleInvoiceDTO.entries,
        trx,
      );
      after.push(...dtoHits(entries, saleInvoiceDTO.invoiceDate, 'accrual'));
      // Payments already applied re-post the invoice's (new) tax on their own dates.
      const cashDates = new Set(
        before.filter((h) => h.basis === 'cash').map((h) => h.date),
      );
      for (const date of cashDates) {
        after.push(...dtoHits(entries, date, 'cash'));
      }
    }
    await this.lock.assertOpen([...before, ...after], trx);
  }

  @OnEvent(events.saleInvoice.onDelivering, OPTS)
  async onInvoiceDelivering({
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceDeliveringPayload) {
    if (!oldSaleInvoice) return;
    const rates = await this.lock.invoiceRateIds([oldSaleInvoice.id], trx);
    await this.lock.assertOpen(
      rates.map((taxRateId) => ({
        taxRateId,
        date: engineDate(oldSaleInvoice.invoiceDate),
        basis: 'accrual' as const,
      })),
      trx,
    );
  }

  @OnEvent(events.saleInvoice.onDeleting, OPTS)
  async onInvoiceDeleting({
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceDeletingPayload) {
    if (!oldSaleInvoice) return;
    await this.lock.assertOpen(
      await this.lock.invoicePostedHits(oldSaleInvoice.id, trx),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onCreating, OPTS)
  async onPaymentCreating({
    paymentReceiveDTO,
    trx,
  }: IPaymentReceivedCreatingPayload) {
    await this.lock.assertOpen(
      await this.paymentDtoHits(paymentReceiveDTO, trx),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onEditing, OPTS)
  async onPaymentEditing({
    paymentReceiveDTO,
    oldPaymentReceive,
    trx,
  }: IPaymentReceivedEditingPayload) {
    const before = oldPaymentReceive
      ? await this.lock.postedHits(
          PAYMENT_RECEIVED_REFERENCE,
          [oldPaymentReceive.id],
          trx,
        )
      : [];
    const after = await this.paymentDtoHits(paymentReceiveDTO, trx);
    await this.lock.assertOpen([...before, ...after], trx);
  }

  @OnEvent(events.paymentReceive.onDeleting, OPTS)
  async onPaymentDeleting({
    oldPaymentReceive,
    trx,
  }: IPaymentReceivedDeletingPayload) {
    if (!oldPaymentReceive) return;
    await this.lock.assertOpen(
      await this.lock.postedHits(
        PAYMENT_RECEIVED_REFERENCE,
        [oldPaymentReceive.id],
        trx,
      ),
      trx,
    );
  }

  /**
   * A1 void: voiding reverses the document's tax on its original dates, which changes a
   * filed period's liability. The Void module awaits this event inside its transaction
   * (after the reversal, before the commit), so throwing here rolls the void back. The
   * reversal rows copy the originals' rate and date, so the posted hits are unchanged.
   * An invoice also counts the cash rows of payments against it; any other document is
   * checked by the tax rows it posted.
   */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, OPTS)
  async onDocumentVoided({
    descriptor,
    documentId,
    trx,
  }: ObDocumentVoidedPayload) {
    const id = Number(documentId);
    const hits: TaxHit[] = [];
    for (const type of descriptor.glTypes) {
      if (type === SALE_INVOICE_REFERENCE) {
        hits.push(...(await this.lock.invoicePostedHits(id, trx)));
      } else {
        hits.push(...(await this.lock.postedHits(type, [id], trx)));
      }
    }
    await this.lock.assertOpen(hits, trx);
  }

  // ---------------------------------------------------------------------------------------
  // Evenbooks P4a: sales receipts (tax in both bases on the receipt date), credit memos
  // (accrual on the credit date) and credit-memo refunds (cash on the refund date). Creates
  // and edits are checked after the write from the saved lines, edits and deletes before the
  // write from the posted rows; voids go through `onDocumentVoided` above.
  // ---------------------------------------------------------------------------------------

  @OnEvent(events.saleReceipt.onCreated, OPTS)
  async onReceiptCreated({
    saleReceipt,
    trx,
  }: {
    saleReceipt: ReceiptLike;
    trx: Trx;
  }) {
    if (!saleReceipt?.closedAt) return;
    await this.lock.assertOpen(
      await this.savedReceiptHits(saleReceipt, trx),
      trx,
    );
  }

  @OnEvent(events.saleReceipt.onEditing, OPTS)
  async onReceiptEditing({
    oldSaleReceipt,
    trx,
  }: {
    oldSaleReceipt: ReceiptLike;
    trx: Trx;
  }) {
    if (!oldSaleReceipt) return;
    await this.lock.assertOpen(
      await this.lock.postedHits(
        SALE_RECEIPT_REFERENCE,
        [oldSaleReceipt.id],
        trx,
      ),
      trx,
    );
  }

  @OnEvent(events.saleReceipt.onEdited, OPTS)
  async onReceiptEdited({
    saleReceipt,
    trx,
  }: {
    saleReceipt: ReceiptLike;
    trx: Trx;
  }) {
    if (!saleReceipt?.closedAt) return;
    await this.lock.assertOpen(
      await this.savedReceiptHits(saleReceipt, trx),
      trx,
    );
  }

  @OnEvent(events.saleReceipt.onClosing, OPTS)
  async onReceiptClosing({
    oldSaleReceipt,
    trx,
  }: {
    oldSaleReceipt: ReceiptLike;
    trx: Trx;
  }) {
    if (!oldSaleReceipt) return;
    await this.lock.assertOpen(
      await this.savedReceiptHits(oldSaleReceipt, trx),
      trx,
    );
  }

  @OnEvent(events.saleReceipt.onDeleting, OPTS)
  async onReceiptDeleting({
    oldSaleReceipt,
    trx,
  }: {
    oldSaleReceipt: ReceiptLike;
    trx: Trx;
  }) {
    if (!oldSaleReceipt) return;
    await this.lock.assertOpen(
      await this.lock.postedHits(
        SALE_RECEIPT_REFERENCE,
        [oldSaleReceipt.id],
        trx,
      ),
      trx,
    );
  }

  @OnEvent(events.creditNote.onCreated, OPTS)
  async onCreditNoteCreated({
    creditNote,
    trx,
  }: {
    creditNote: CreditNoteLike;
    trx: Trx;
  }) {
    if (!creditNote?.openedAt) return;
    await this.lock.assertOpen(
      await this.savedCreditNoteHits(creditNote, trx),
      trx,
    );
  }

  @OnEvent(events.creditNote.onEditing, OPTS)
  async onCreditNoteEditing({
    oldCreditNote,
    trx,
  }: {
    oldCreditNote: CreditNoteLike;
    trx: Trx;
  }) {
    if (!oldCreditNote) return;
    // The cash rows of its refunds are rewritten with the credit note.
    const refunds = await this.lock.creditNoteRefunds(oldCreditNote.id, trx);
    await this.lock.assertOpen(
      [
        ...(await this.lock.postedHits(
          CREDIT_NOTE_REFERENCE,
          [oldCreditNote.id],
          trx,
        )),
        ...(await this.lock.postedHits(
          REFUND_CREDIT_NOTE_REFERENCE,
          refunds.map((r) => r.id),
          trx,
        )),
      ],
      trx,
    );
  }

  @OnEvent(events.creditNote.onEdited, OPTS)
  async onCreditNoteEdited({
    creditNote,
    trx,
  }: {
    creditNote: CreditNoteLike;
    trx: Trx;
  }) {
    if (!creditNote?.openedAt) return;
    const refunds = await this.lock.creditNoteRefunds(creditNote.id, trx);
    const rates = refunds.length
      ? await this.lock.entryRateIds(
          CREDIT_NOTE_REFERENCE,
          [creditNote.id],
          trx,
        )
      : [];
    await this.lock.assertOpen(
      [
        ...(await this.savedCreditNoteHits(creditNote, trx)),
        ...refunds.flatMap(({ date }) =>
          rates.map((taxRateId) => ({
            taxRateId,
            date,
            basis: 'cash' as const,
          })),
        ),
      ],
      trx,
    );
  }

  @OnEvent(events.creditNote.onOpening, OPTS)
  async onCreditNoteOpening({
    oldCreditNote,
    trx,
  }: {
    oldCreditNote: CreditNoteLike;
    trx: Trx;
  }) {
    if (!oldCreditNote) return;
    await this.lock.assertOpen(
      await this.savedCreditNoteHits(oldCreditNote, trx),
      trx,
    );
  }

  @OnEvent(events.creditNote.onDeleting, OPTS)
  async onCreditNoteDeleting({
    oldCreditNote,
    trx,
  }: {
    oldCreditNote: CreditNoteLike;
    trx: Trx;
  }) {
    if (!oldCreditNote) return;
    await this.lock.assertOpen(
      await this.lock.postedHits(
        CREDIT_NOTE_REFERENCE,
        [oldCreditNote.id],
        trx,
      ),
      trx,
    );
  }

  /** A refund moves the credit memo's tax in the cash basis on the refund date. */
  @OnEvent(events.creditNote.onRefundCreating, OPTS)
  async onCreditNoteRefundCreating({
    creditNote,
    newCreditNoteDTO,
    trx,
  }: {
    creditNote: CreditNoteLike;
    newCreditNoteDTO: { date?: unknown };
    trx: Trx;
  }) {
    if (!creditNote || !newCreditNoteDTO?.date) return;
    const rates = await this.lock.entryRateIds(
      CREDIT_NOTE_REFERENCE,
      [creditNote.id],
      trx,
    );
    const date = engineDate(newCreditNoteDTO.date);
    await this.lock.assertOpen(
      rates.map((taxRateId) => ({ taxRateId, date, basis: 'cash' as const })),
      trx,
    );
  }

  @OnEvent(events.creditNote.onRefundDeleting, OPTS)
  async onCreditNoteRefundDeleting({
    refundCreditId,
    oldRefundCredit,
    trx,
  }: {
    refundCreditId?: number;
    oldRefundCredit?: { id: number };
    trx: Trx;
  }) {
    const id = Number(oldRefundCredit?.id ?? refundCreditId);
    if (!id) return;
    await this.lock.assertOpen(
      await this.lock.postedHits(REFUND_CREDIT_NOTE_REFERENCE, [id], trx),
      trx,
    );
  }

  /** A receipt's saved lines' rates on its date, in both bases (its GL rows carry no basis). */
  private async savedReceiptHits(
    receipt: ReceiptLike,
    trx: Trx,
  ): Promise<TaxHit[]> {
    const rates = await this.lock.entryRateIds(
      SALE_RECEIPT_REFERENCE,
      [receipt.id],
      trx,
    );
    if (!rates.length) return [];
    const date = ymd(receipt.receiptDate);
    return rates.map((taxRateId) => ({ taxRateId, date, basis: null }));
  }

  /** A credit memo's saved lines' rates on its date, accrual basis. */
  private async savedCreditNoteHits(
    creditNote: CreditNoteLike,
    trx: Trx,
  ): Promise<TaxHit[]> {
    const rates = await this.lock.entryRateIds(
      CREDIT_NOTE_REFERENCE,
      [creditNote.id],
      trx,
    );
    if (!rates.length) return [];
    const date = ymd(creditNote.creditNoteDate);
    return rates.map((taxRateId) => ({
      taxRateId,
      date,
      basis: 'accrual' as const,
    }));
  }

  /** A saved invoice's tax: its lines' rates, accrual on its date and cash on the given dates. */
  private async savedInvoiceHits(
    saleInvoice: { id: number; invoiceDate: unknown },
    cashDates: string[],
    trx: any,
  ): Promise<TaxHit[]> {
    const rates = await this.lock.invoiceRateIds([saleInvoice.id], trx);
    if (!rates.length) return [];
    const date = ymd(saleInvoice.invoiceDate);
    return [
      ...rates.map((taxRateId) => ({
        taxRateId,
        date,
        basis: 'accrual' as const,
      })),
      ...cashDates.flatMap((d) =>
        rates.map((taxRateId) => ({
          taxRateId,
          date: d,
          basis: 'cash' as const,
        })),
      ),
    ];
  }

  /** A payment's cash-basis tax: the paid invoices' rates on the payment date. */
  private async paymentDtoHits(
    dto: { paymentDate?: unknown; entries?: Array<{ invoiceId?: number }> },
    trx: any,
  ): Promise<TaxHit[]> {
    if (!dto?.paymentDate) return [];
    const invoiceIds = [
      ...new Set(
        (dto.entries || [])
          .map((e) => Number(e?.invoiceId))
          .filter((id) => id > 0),
      ),
    ];
    const rates = await this.lock.invoiceRateIds(invoiceIds, trx);
    if (!rates.length) return [];
    const date = engineDate(dto.paymentDate);
    return rates.map((taxRateId) => ({
      taxRateId,
      date,
      basis: 'cash' as const,
    }));
  }
}
