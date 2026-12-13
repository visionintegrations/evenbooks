import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  ISaleInvoiceDeletingPayload,
  ISaleInvoiceEditingPayload,
} from '@/modules/SaleInvoices/SaleInvoice.types';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import { ObCustomerDepositAllocation } from './models/ObCustomerDepositAllocation.model';
import {
  CustomerDepositError,
  customerDepositError,
} from './CustomerDeposits.utils';

/**
 * Evenbooks B1: an invoice settled (partly) by a customer deposit keeps its customer and
 * currency, and can't be deleted while the application is live (void it first). The
 * engine already rejects lowering the total below the paid amount, which includes
 * deposit applications.
 */
@Injectable()
export class CustomerDepositInvoiceGuardSubscriber {
  constructor(
    @Inject(ObCustomerDepositAllocation.name)
    private readonly allocationModel: TenantModelProxy<
      typeof ObCustomerDepositAllocation
    >,
  ) {}

  private async liveApplication(invoiceId: number, trx?: Knex.Transaction) {
    try {
      return await this.allocationModel()
        .query(trx)
        .where('invoice_id', invoiceId)
        .where('type', 'invoice')
        .whereNull('voided_at')
        .first();
    } catch (e) {
      if (isMissingTableError(e)) return null;
      throw e;
    }
  }

  @OnEvent(events.saleInvoice.onDeleting, { suppressErrors: false })
  async guardInvoiceDeleting({
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceDeletingPayload) {
    if (await this.liveApplication(oldSaleInvoice.id, trx)) {
      throw customerDepositError(
        CustomerDepositError.INVOICE_HAS_CUSTOMER_DEPOSITS,
        { invoiceId: oldSaleInvoice.id },
      );
    }
  }

  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  async guardInvoiceEditing({
    oldSaleInvoice,
    saleInvoiceDTO,
    trx,
  }: ISaleInvoiceEditingPayload) {
    const dto = saleInvoiceDTO as any;
    const customerChanged =
      dto.customerId !== undefined &&
      dto.customerId !== oldSaleInvoice.customerId;
    const currencyChanged =
      dto.currencyCode !== undefined &&
      dto.currencyCode !== oldSaleInvoice.currencyCode;
    if (!customerChanged && !currencyChanged) return;
    if (await this.liveApplication(oldSaleInvoice.id, trx)) {
      throw customerDepositError(
        CustomerDepositError.INVOICE_HAS_CUSTOMER_DEPOSITS,
        { invoiceId: oldSaleInvoice.id },
      );
    }
  }
}
