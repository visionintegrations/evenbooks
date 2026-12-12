import { Injectable } from '@nestjs/common';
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

const ymd = (d: unknown) => (d ? moment(d as any).format('YYYY-MM-DD') : null);

/** Evenbooks A4: payment terms → invoice due date; guard deleting parent customers. */
@Injectable()
export class ObCustomersSubscriber {
  constructor(
    private readonly paymentTerms: PaymentTermsService,
    private readonly profiles: CustomerProfilesService,
  ) {}

  @OnEvent(events.saleInvoice.onTransformingDTO, { suppressErrors: false })
  async applyPaymentTerms({
    customer,
    saleInvoiceDTO,
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceTransformingDTOPayload) {
    const ids = new Set<number>();
    const profile = await this.profiles.getProfileRow(customer.id, trx);
    const defaultTerm = await this.paymentTerms.getDefaultTerm(trx);
    const oldTermId = (oldSaleInvoice as any)?.paymentTermId || null;
    [saleInvoiceDTO.paymentTermId, oldTermId, profile?.paymentTermId].forEach(
      (id) => id && ids.add(id),
    );
    const terms = new Map<number, ObPaymentTerm>();
    for (const id of ids) {
      const t = await this.paymentTerms.getTerm(id, trx).catch(() => null);
      if (t) terms.set(id, t);
    }
    if (defaultTerm) terms.set(defaultTerm.id, defaultTerm);

    try {
      const resolved = resolveInvoiceDueDate({
        invoiceDate: ymd(saleInvoiceDTO.invoiceDate),
        dueDate: ymd(saleInvoiceDTO.dueDate),
        dtoTermId: saleInvoiceDTO.paymentTermId || null,
        oldTermId,
        customerTermId: profile?.paymentTermId || null,
        defaultTermId: defaultTerm?.id || null,
        oldDueDate: ymd(oldSaleInvoice?.dueDate),
        findTerm: (id) => terms.get(id) || null,
      });
      saleInvoiceDTO.dueDate = resolved.dueDate as any;
      saleInvoiceDTO.paymentTermId = resolved.paymentTermId;
    } catch (e) {
      if (e instanceof ObRuleError) {
        throw new ServiceError(e.errorType, 'The payment term was not found.');
      }
      throw e;
    }
  }

  @OnEvent(events.customers.onDeleting, { suppressErrors: false })
  async preventDeletingParent({ customerId }: ICustomerDeletingPayload) {
    await this.profiles.assertNoSubCustomers(customerId);
  }
}
