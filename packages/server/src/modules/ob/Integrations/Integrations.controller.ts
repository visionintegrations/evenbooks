import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Ability } from '@casl/ability';
import type { Request } from 'express';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermissions } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CreateCustomerDto } from '@/modules/Customers/dtos/CreateCustomer.dto';
import { CreateVendorDto } from '@/modules/Vendors/dtos/CreateVendor.dto';
import { CreateItemDto } from '@/modules/Items/dtos/Item.dto';
import { CreateSaleInvoiceDto } from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import { CreateSaleEstimateDto } from '@/modules/SaleEstimates/dtos/SaleEstimate.dto';
import { OB_ENTITY_DEFS } from '../Search/ObEntityTypes';
import {
  ExternalIdsService,
  assertSourceNotReserved,
  validateEntityType,
} from './ExternalIds.service';
import { IntegrationsUpsertService } from './IntegrationsUpsert.service';
import {
  ExternalIdKeyQueryDto,
  ListExternalIdsQueryDto,
  LookupExternalIdQueryDto,
  SetExternalIdDto,
} from './dtos/ExternalIds.dto';

const UPSERT_DESCRIPTION =
  'Idempotent by (source, external_id): repeating the call edits the same record. The Idempotency-Key header is ignored on upsert routes.';

type AbilityRequest = Request & { ability?: Ability };

/** Throws 403 unless the caller can `action` the entity type's engine subject. */
function assertCan(req: AbilityRequest, action: string, entityType: unknown) {
  const { subject } = OB_ENTITY_DEFS[validateEntityType(entityType)];
  if (!req.ability?.can(action, subject)) {
    throw new ForbiddenException(
      `You do not have permission to ${action} ${subject}`,
    );
  }
}

const createAndEdit = (subject: AbilitySubject) =>
  RequirePermissions(
    { ability: 'Create', subject },
    { ability: 'Edit', subject },
  );

/**
 * Evenbooks A6: integration API (external ids, upsert-by-external-id). Write routes refuse `qbo*` sources
 * (reserved for the migration import, whose services call ExternalIdsService directly).
 */
@Controller('integrations')
@ApiTags('Evenbooks - Integrations')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class IntegrationsController {
  constructor(
    private readonly externalIds: ExternalIdsService,
    private readonly upserts: IntegrationsUpsertService,
  ) {}

  // Permissions depend on entity_type, so they are checked in the handlers.
  @Put('external-ids')
  @ApiOperation({ summary: "Link a record to an external system's id." })
  setExternalId(@Body() dto: SetExternalIdDto, @Req() req: AbilityRequest) {
    assertCan(req, 'Edit', dto.entityType);
    assertSourceNotReserved(dto.source);
    return this.externalIds.setExternalId(dto);
  }

  @Get('external-ids')
  @ApiOperation({ summary: "List a record's external ids." })
  listExternalIds(
    @Query() query: ListExternalIdsQueryDto,
    @Req() req: AbilityRequest,
  ) {
    assertCan(req, 'View', query.entityType);
    return this.externalIds.listForEntity(query.entityType, query.entityId);
  }

  @Get('external-ids/lookup')
  @ApiOperation({ summary: 'Find the record linked to an external id.' })
  lookupExternalId(
    @Query() query: LookupExternalIdQueryDto,
    @Req() req: AbilityRequest,
  ) {
    assertCan(req, 'View', query.entityType);
    return this.externalIds.lookup(query);
  }

  @Delete('external-ids/:id')
  @ApiOperation({ summary: 'Remove an external id link (the record stays).' })
  async deleteExternalId(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AbilityRequest,
  ) {
    const row = await this.externalIds.getById(id);
    assertCan(req, 'Edit', row.entityType);
    assertSourceNotReserved(row.source);
    await this.externalIds.deleteById(id);
    return { id, message: 'The external id link has been removed.' };
  }

  @Put('customers/upsert')
  @createAndEdit(AbilitySubject.Customer)
  @ApiOperation({
    summary: 'Create or update the customer linked to an external id.',
    description: UPSERT_DESCRIPTION,
  })
  upsertCustomer(
    @Query() key: ExternalIdKeyQueryDto,
    @Body() dto: CreateCustomerDto,
  ) {
    assertSourceNotReserved(key.source);
    return this.upserts.upsertCustomer(key, dto);
  }

  @Put('vendors/upsert')
  @createAndEdit(AbilitySubject.Vendor)
  @ApiOperation({
    summary: 'Create or update the vendor linked to an external id.',
    description: UPSERT_DESCRIPTION,
  })
  upsertVendor(
    @Query() key: ExternalIdKeyQueryDto,
    @Body() dto: CreateVendorDto,
  ) {
    assertSourceNotReserved(key.source);
    return this.upserts.upsertVendor(key, dto);
  }

  @Put('items/upsert')
  @createAndEdit(AbilitySubject.Item)
  @ApiOperation({
    summary: 'Create or update the item linked to an external id.',
    description: UPSERT_DESCRIPTION,
  })
  upsertItem(@Query() key: ExternalIdKeyQueryDto, @Body() dto: CreateItemDto) {
    assertSourceNotReserved(key.source);
    return this.upserts.upsertItem(key, dto);
  }

  @Put('invoices/upsert')
  @createAndEdit(AbilitySubject.SaleInvoice)
  @ApiOperation({
    summary: 'Create or update the invoice linked to an external id.',
    description: UPSERT_DESCRIPTION,
  })
  upsertInvoice(
    @Query() key: ExternalIdKeyQueryDto,
    @Body() dto: CreateSaleInvoiceDto,
  ) {
    assertSourceNotReserved(key.source);
    return this.upserts.upsertInvoice(key, dto);
  }

  @Put('estimates/upsert')
  @createAndEdit(AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary: 'Create or update the estimate linked to an external id.',
    description: UPSERT_DESCRIPTION,
  })
  upsertEstimate(
    @Query() key: ExternalIdKeyQueryDto,
    @Body() dto: CreateSaleEstimateDto,
  ) {
    assertSourceNotReserved(key.source);
    return this.upserts.upsertEstimate(key, dto);
  }
}
