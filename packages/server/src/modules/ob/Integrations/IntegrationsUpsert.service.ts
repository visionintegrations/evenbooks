import { BadRequestException, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CustomersApplication } from '@/modules/Customers/CustomersApplication.service';
import { VendorsApplication } from '@/modules/Vendors/VendorsApplication.service';
import { ItemsApplicationService } from '@/modules/Items/ItemsApplication.service';
import { SaleInvoiceApplication } from '@/modules/SaleInvoices/SaleInvoices.application';
import { SaleEstimatesApplication } from '@/modules/SaleEstimates/SaleEstimates.application';
import { CreateCustomerDto } from '@/modules/Customers/dtos/CreateCustomer.dto';
import { EditCustomerDto } from '@/modules/Customers/dtos/EditCustomer.dto';
import { CreateVendorDto } from '@/modules/Vendors/dtos/CreateVendor.dto';
import { EditVendorDto } from '@/modules/Vendors/dtos/EditVendor.dto';
import { CreateItemDto, EditItemDto } from '@/modules/Items/dtos/Item.dto';
import {
  CreateSaleInvoiceDto,
  EditSaleInvoiceDto,
} from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import {
  CreateSaleEstimateDto,
  EditSaleEstimateDto,
} from '@/modules/SaleEstimates/dtos/SaleEstimate.dto';
import { ExternalIdsService, UpsertResult } from './ExternalIds.service';
import { ExternalIdKeyQueryDto } from './dtos/ExternalIds.dto';

/**
 * Re-validates a create DTO as the engine's edit DTO. Fields the edit DTO does not
 * accept (e.g. a customer's opening balance) are dropped, as on the engine's edit route.
 */
export async function toEditDto<T extends object>(
  cls: ClassConstructor<T>,
  createDto: object,
): Promise<T> {
  const dto = plainToInstance(cls, JSON.parse(JSON.stringify(createDto)));
  const errors = await validate(dto, { whitelist: true });
  if (errors.length > 0) throw new BadRequestException(errors);
  return dto;
}

const idOf = (record: number | { id: number }) =>
  typeof record === 'number' ? record : record.id;

/** Evenbooks A6: upsert-by-external-id for customers, vendors, items, invoices and estimates. */
@Injectable()
export class IntegrationsUpsertService {
  constructor(
    private readonly externalIds: ExternalIdsService,
    private readonly customers: CustomersApplication,
    private readonly vendors: VendorsApplication,
    private readonly items: ItemsApplicationService,
    private readonly invoices: SaleInvoiceApplication,
    private readonly estimates: SaleEstimatesApplication,
  ) {}

  upsertCustomer(
    key: ExternalIdKeyQueryDto,
    dto: CreateCustomerDto,
    trx?: Knex.Transaction,
  ): Promise<UpsertResult> {
    return this.externalIds.upsert(
      { ...key, entityType: 'customer' },
      {
        create: async (t) => idOf(await this.customers.createCustomer(dto, t)),
        edit: async (id) =>
          this.customers.editCustomer(
            id,
            await toEditDto(EditCustomerDto, dto),
          ),
      },
      trx,
    );
  }

  upsertVendor(
    key: ExternalIdKeyQueryDto,
    dto: CreateVendorDto,
    trx?: Knex.Transaction,
  ): Promise<UpsertResult> {
    return this.externalIds.upsert(
      { ...key, entityType: 'vendor' },
      {
        create: async (t) => idOf(await this.vendors.createVendor(dto, t)),
        edit: async (id) =>
          this.vendors.editVendor(id, await toEditDto(EditVendorDto, dto)),
      },
      trx,
    );
  }

  upsertItem(
    key: ExternalIdKeyQueryDto,
    dto: CreateItemDto,
    trx?: Knex.Transaction,
  ): Promise<UpsertResult> {
    return this.externalIds.upsert(
      { ...key, entityType: 'item' },
      {
        create: async (t) => idOf(await this.items.createItem(dto, t)),
        edit: async (id) =>
          this.items.editItem(id, await toEditDto(EditItemDto, dto)),
      },
      trx,
    );
  }

  upsertInvoice(
    key: ExternalIdKeyQueryDto,
    dto: CreateSaleInvoiceDto,
    trx?: Knex.Transaction,
  ): Promise<UpsertResult> {
    return this.externalIds.upsert(
      { ...key, entityType: 'invoice' },
      {
        create: async (t) =>
          idOf(await this.invoices.createSaleInvoice(dto, t)),
        edit: async (id) =>
          this.invoices.editSaleInvoice(
            id,
            await toEditDto(EditSaleInvoiceDto, dto),
          ),
      },
      trx,
    );
  }

  upsertEstimate(
    key: ExternalIdKeyQueryDto,
    dto: CreateSaleEstimateDto,
    trx?: Knex.Transaction,
  ): Promise<UpsertResult> {
    return this.externalIds.upsert(
      { ...key, entityType: 'estimate' },
      {
        create: async (t) =>
          idOf(await this.estimates.createSaleEstimate(dto, t)),
        edit: async (id) =>
          this.estimates.editSaleEstimate(
            id,
            await toEditDto(EditSaleEstimateDto, dto),
          ),
      },
      trx,
    );
  }
}
