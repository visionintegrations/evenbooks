import { BadRequestException, Injectable } from '@nestjs/common';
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
import { ClsService } from 'nestjs-cls';
import {
  ExternalIdsService,
  UpsertOperations,
  UpsertResult,
} from './ExternalIds.service';
import { upsertGate } from './UpsertGate';
import { ExternalIdKeyQueryDto } from './dtos/ExternalIds.dto';

/**
 * Re-validates a create DTO as the engine's edit DTO. Fields the edit DTO does not
 * accept (e.g. a customer's opening balance) are dropped, as on the engine's edit route.
 */
export async function toEditDto<T extends object>(
  cls: ClassConstructor<T>,
  createDto: object,
): Promise<T> {
  const dto = plainToInstance(cls, clonePlain(createDto));
  const errors = await validate(dto, { whitelist: true });
  if (errors.length > 0) throw new BadRequestException(errors);
  return dto;
}

/** A plain deep copy of a validated DTO. */
export const clonePlain = (dto: object): object =>
  JSON.parse(JSON.stringify(dto));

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
    private readonly cls?: ClsService,
  ) {}

  /** Runs the engine create/edit through the organization's upsert gate. */
  private gated(ops: UpsertOperations): UpsertOperations {
    const gate = upsertGate(this.cls?.get<string>('organizationId'));
    return {
      create: () => gate.run(ops.create),
      edit: (id) => gate.run(() => ops.edit(id)),
    };
  }

  upsertCustomer(
    key: ExternalIdKeyQueryDto,
    dto: CreateCustomerDto,
  ): Promise<UpsertResult> {
    // The edit after a lost race must see the request as sent, not what create left behind.
    const original = clonePlain(dto);
    return this.externalIds.upsert(
      { ...key, entityType: 'customer' },
      this.gated({
        create: async () => idOf(await this.customers.createCustomer(dto)),
        edit: async (id) =>
          this.customers.editCustomer(
            id,
            await toEditDto(EditCustomerDto, original),
          ),
      }),
    );
  }

  upsertVendor(
    key: ExternalIdKeyQueryDto,
    dto: CreateVendorDto,
  ): Promise<UpsertResult> {
    // The edit after a lost race must see the request as sent, not what create left behind.
    const original = clonePlain(dto);
    return this.externalIds.upsert(
      { ...key, entityType: 'vendor' },
      this.gated({
        create: async () => idOf(await this.vendors.createVendor(dto)),
        edit: async (id) =>
          this.vendors.editVendor(id, await toEditDto(EditVendorDto, original)),
      }),
    );
  }

  upsertItem(
    key: ExternalIdKeyQueryDto,
    dto: CreateItemDto,
  ): Promise<UpsertResult> {
    // The edit after a lost race must see the request as sent, not what create left behind.
    const original = clonePlain(dto);
    return this.externalIds.upsert(
      { ...key, entityType: 'item' },
      this.gated({
        create: async () => idOf(await this.items.createItem(dto)),
        edit: async (id) =>
          this.items.editItem(id, await toEditDto(EditItemDto, original)),
      }),
    );
  }

  upsertInvoice(
    key: ExternalIdKeyQueryDto,
    dto: CreateSaleInvoiceDto,
  ): Promise<UpsertResult> {
    // The edit after a lost race must see the request as sent, not what create left behind.
    const original = clonePlain(dto);
    return this.externalIds.upsert(
      { ...key, entityType: 'invoice' },
      this.gated({
        create: async () => idOf(await this.invoices.createSaleInvoice(dto)),
        edit: async (id) =>
          this.invoices.editSaleInvoice(
            id,
            await toEditDto(EditSaleInvoiceDto, original),
          ),
      }),
    );
  }

  upsertEstimate(
    key: ExternalIdKeyQueryDto,
    dto: CreateSaleEstimateDto,
  ): Promise<UpsertResult> {
    // The edit after a lost race must see the request as sent, not what create left behind.
    const original = clonePlain(dto);
    return this.externalIds.upsert(
      { ...key, entityType: 'estimate' },
      this.gated({
        create: async () => idOf(await this.estimates.createSaleEstimate(dto)),
        edit: async (id) =>
          this.estimates.editSaleEstimate(
            id,
            await toEditDto(EditSaleEstimateDto, original),
          ),
      }),
    );
  }
}
