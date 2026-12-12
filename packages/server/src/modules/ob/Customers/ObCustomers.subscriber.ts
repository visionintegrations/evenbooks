import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import * as moment from 'moment';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { Customer } from '@/modules/Customers/models/Customer';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { ICustomerDeletingPayload } from '@/modules/Customers/types/Customers.types';
import {
  CreateSaleInvoiceDto,
  EditSaleInvoiceDto,
} from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import { PaymentTermsService } from './PaymentTerms.service';
import { CustomerProfilesService } from './CustomerProfiles.service';
import { ObRuleError, resolveInvoiceDueDate } from './ObCustomers.utils';
import { ObPaymentTerm } from './models/ObPaymentTerm.model';

export interface ISaleInvoiceTransformingDTOPayload {
  customer: Customer;
  saleInvoiceDTO: CreateSaleInvoiceDto | EditSaleInvoiceDto;
  oldSaleInvoice?: SaleInvoice;
  trx?: Knex.Transaction;
}

const RULE_MESSAGES: Record<string, string> = {
  PAYMENT_TERM_NOT_FOUND: 'The payment term was not found.',
  PAYMENT_TERM_INACTIVE: 'The payment term is inactive.',
};

/**
 * True only for MySQL "table doesn't exist" on an Evenbooks `ob_` table, i.e. a
 * tenant whose A4 migration has not run. Anything else is a real error.
 */
export const isMissingTableError = (e: any) => {
  const code = e?.nativeError?.code || e?.code;
  const message = String(e?.nativeError?.sqlMessage || e?.message || '');
  return code === 'ER_NO_SUCH_TABLE' && /[.`'\s]ob_/i.test(message);
};

const ymd = (d: unknown) => (d ? moment(d as any).format('YYYY-MM-DD') : null);

/** Evenbooks A4: payment terms → invoice due date; guard deleting parent customers. */
@Injectable()
export class ObCustomersSubscriber {
  private readonly logger = new Logger(ObCustomersSubscriber.name);

  constructor(
    private readonly paymentTerms: PaymentTermsService,
    private readonly profiles: CustomerProfilesService,
  ) {}

  @OnEvent(events.saleInvoice.onTransformingDTO, { suppressErrors: false })
  async applyPaymentTerms(payload: ISaleInvoiceTransformingDTOPayload) {
    try {
      await this.resolveTerms(payload);
    } catch (e) {
      if (!isMissingTableError(e)) throw e;
      this.applyWithoutTermTables(payload);
    }
  }

  private async resolveTerms({
    customer,
    saleInvoiceDTO,
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceTransformingDTOPayload) {
    const profile = await this.profiles.getProfileRow(customer.id, trx);
    const defaultTerm = await this.paymentTerms.getDefaultTerm(trx);
    const oldTermId = (oldSaleInvoice as any)?.paymentTermId || null;
    const ids = new Set<number>();
    [saleInvoiceDTO.paymentTermId, oldTermId, profile?.paymentTermId].forEach(
      (id) => typeof id === 'number' && id && ids.add(id),
    );
    const terms = new Map<number, ObPaymentTerm>();
    for (const id of ids) {
      const t = await this.paymentTerms.findTerm(id, trx);
      if (t) terms.set(id, t);
    }
    if (defaultTerm) terms.set(defaultTerm.id, defaultTerm);

    try {
      const resolved = resolveInvoiceDueDate({
        isEdit: !!oldSaleInvoice,
        invoiceDate: ymd(saleInvoiceDTO.invoiceDate),
        dueDate: ymd(saleInvoiceDTO.dueDate),
        // undefined keeps/infers the term, null clears it.
        dtoTermId: saleInvoiceDTO.paymentTermId,
        oldInvoiceDate: ymd(oldSaleInvoice?.invoiceDate),
        oldTermId,
        oldDueDate: ymd(oldSaleInvoice?.dueDate),
        customerTermId: profile?.paymentTermId || null,
        defaultTermId: defaultTerm?.id || null,
        findTerm: (id) => terms.get(id) || null,
      });
      saleInvoiceDTO.dueDate = resolved.dueDate as any;
      saleInvoiceDTO.paymentTermId = resolved.paymentTermId;
    } catch (e) {
      if (e instanceof ObRuleError) {
        throw new ServiceError(e.errorType, RULE_MESSAGES[e.errorType]);
      }
      throw e;
    }
  }

  /**
   * Defence in depth for a tenant whose migrations have not run (no ob_* tables and
   * no sales_invoices.payment_term_id): invoices keep working the engine's way. A
   * requested term is refused rather than silently dropped.
   */
  private applyWithoutTermTables({
    saleInvoiceDTO,
    oldSaleInvoice,
  }: ISaleInvoiceTransformingDTOPayload) {
    if (typeof saleInvoiceDTO.paymentTermId === 'number') {
      throw new ServiceError(
        'PAYMENT_TERMS_UNAVAILABLE',
        'Payment terms are not set up for this company yet (tenant migrations pending).',
      );
    }
    this.logger.error(
      'ob_* tables missing; invoice saved without payment terms',
    );
    delete saleInvoiceDTO.paymentTermId;
    if (!saleInvoiceDTO.dueDate) {
      saleInvoiceDTO.dueDate = (oldSaleInvoice?.dueDate ||
        saleInvoiceDTO.invoiceDate) as any;
    }
  }

  @OnEvent(events.customers.onDeleting, { suppressErrors: false })
  async preventDeletingParent({ customerId }: ICustomerDeletingPayload) {
    try {
      await this.profiles.assertNoSubCustomers(customerId);
    } catch (e) {
      // No profiles table means no sub-customers can exist.
      if (!isMissingTableError(e)) throw e;
    }
  }
}
