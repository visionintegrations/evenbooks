import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import {
  ISaleInvoiceCreatingPaylaod,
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
  PAYMENT_RECEIVED_REFERENCE,
  SalesTaxPeriodLock,
  TaxHit,
  dtoHits,
  engineDate,
} from './SalesTaxPeriodLock';

const OPTS = { suppressErrors: false };

/**
 * Evenbooks C2: tax return lock. Rejects creating, editing, delivering or deleting a sales
 * document whose sales tax falls (before or after the change) in a filed period of the
 * affected agency. The engine only posts sales tax with a rate from invoices (accrual) and
 * payments received against them (cash), so those are the documents guarded; purchase tax is
 * not part of the liability (see the design note).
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
    await this.lock.assertOpen(
      dtoHits(saleInvoiceDTO.entries, saleInvoiceDTO.invoiceDate, 'accrual'),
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
      after.push(
        ...dtoHits(
          saleInvoiceDTO.entries,
          saleInvoiceDTO.invoiceDate,
          'accrual',
        ),
      );
      // Payments already applied re-post the invoice's (new) tax on their own dates.
      const cashDates = new Set(
        before.filter((h) => h.basis === 'cash').map((h) => h.date),
      );
      for (const date of cashDates) {
        after.push(...dtoHits(saleInvoiceDTO.entries, date, 'cash'));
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
