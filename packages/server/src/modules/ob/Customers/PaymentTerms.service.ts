import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { ObPaymentTerm } from './models/ObPaymentTerm.model';
import { ObCustomerProfile } from './models/ObCustomerProfile.model';
import { ObCustomersError, computeTermDueDate } from './ObCustomers.utils';
import {
  CreatePaymentTermDto,
  EditPaymentTermDto,
  GetPaymentTermsQueryDto,
} from './dtos/ObCustomers.dto';

/** Evenbooks A4: the managed payment terms list. */
@Injectable()
export class PaymentTermsService {
  constructor(
    private readonly uow: UnitOfWork,

    @Inject(ObPaymentTerm.name)
    private readonly termModel: TenantModelProxy<typeof ObPaymentTerm>,

    @Inject(ObCustomerProfile.name)
    private readonly profileModel: TenantModelProxy<typeof ObCustomerProfile>,

    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,
  ) {}

  public getTerms(query: GetPaymentTermsQueryDto = {}) {
    return this.termModel()
      .query()
      .onBuild((q) => {
        if (query.active) q.where('active', true);
      })
      .orderBy([
        { column: 'type', order: 'asc' },
        { column: 'due_days', order: 'asc' },
        { column: 'name', order: 'asc' },
      ]);
  }

  public async getTerm(id: number, trx?: Knex.Transaction) {
    const term = await this.termModel().query(trx).findById(id);
    if (!term) {
      throw new ServiceError(
        ObCustomersError.PAYMENT_TERM_NOT_FOUND,
        'The payment term was not found.',
        null,
        404,
      );
    }
    return term;
  }

  /** The term or null (no error). */
  public findTerm(id: number, trx?: Knex.Transaction) {
    return this.termModel()
      .query(trx)
      .findById(id)
      .then((t) => t || null);
  }

  public getDefaultTerm(trx?: Knex.Transaction) {
    return this.termModel()
      .query(trx)
      .where('is_default', true)
      .where('active', true)
      .first();
  }

  public async previewDueDate(id: number, date: string) {
    const term = await this.getTerm(id);
    return {
      paymentTermId: term.id,
      date,
      dueDate: computeTermDueDate(term, date.slice(0, 10)),
    };
  }

  public createTerm(dto: CreatePaymentTermDto) {
    return this.uow.withTransaction(async (trx) => {
      const obj = await this.validateAndShape(dto, undefined, trx);
      return this.termModel().query(trx).insertAndFetch(obj);
    });
  }

  public editTerm(id: number, dto: EditPaymentTermDto) {
    return this.uow.withTransaction(async (trx) => {
      await this.getTerm(id, trx);
      const obj = await this.validateAndShape(dto, id, trx);
      return this.termModel().query(trx).patchAndFetchById(id, obj);
    });
  }

  /** Deletes a term no customer or invoice uses; used terms should be made inactive. */
  public deleteTerm(id: number) {
    return this.uow.withTransaction(async (trx) => {
      await this.getTerm(id, trx);
      const usedByCustomer = await this.profileModel()
        .query(trx)
        .where('payment_term_id', id)
        .first();
      const usedByInvoice = await this.saleInvoiceModel()
        .query(trx)
        .where('payment_term_id', id)
        .first();
      if (usedByCustomer || usedByInvoice) {
        throw new ServiceError(
          ObCustomersError.PAYMENT_TERM_IN_USE,
          'The payment term is used by customers or invoices. Make it inactive instead.',
        );
      }
      await this.termModel().query(trx).deleteById(id);
      return { id };
    });
  }

  private async validateAndShape(
    dto: CreatePaymentTermDto,
    id: number | undefined,
    trx: Knex.Transaction,
  ) {
    const type = dto.type || 'days';
    const name = dto.name.trim();
    const dup = await this.termModel()
      .query(trx)
      .where('name', name)
      .onBuild((q) => {
        if (id) q.whereNot('id', id);
      })
      .first();
    if (dup) {
      throw new ServiceError(
        ObCustomersError.PAYMENT_TERM_NAME_EXISTS,
        'A payment term with this name already exists.',
      );
    }
    if (
      (type === 'days' &&
        (dto.dueDays === undefined || dto.dueDays === null)) ||
      (type === 'day_of_month' && !dto.dayOfMonth)
    ) {
      throw new ServiceError(
        ObCustomersError.PAYMENT_TERM_INVALID,
        'Give due_days for "days" terms or day_of_month for "day_of_month" terms.',
      );
    }
    if (dto.isDefault) {
      // Only one company default.
      await this.termModel()
        .query(trx)
        .where('is_default', true)
        .onBuild((q) => {
          if (id) q.whereNot('id', id);
        })
        .patch({ isDefault: false });
    }
    return {
      name,
      type,
      dueDays: type === 'days' ? dto.dueDays : null,
      dayOfMonth: type === 'day_of_month' ? dto.dayOfMonth : null,
      dueNextMonthWithinDays:
        type === 'day_of_month' ? dto.dueNextMonthWithinDays || 0 : null,
      active: dto.active ?? true,
      isDefault: dto.isDefault ?? false,
    } as Partial<ObPaymentTerm>;
  }
}
