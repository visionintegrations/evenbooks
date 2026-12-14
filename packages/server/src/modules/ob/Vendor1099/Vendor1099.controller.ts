import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseIntPipe,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Ability } from '@casl/ability';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { SkipSerialize } from '@/common/decorators/SkipSerialize.decorator';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { VendorAction } from '@/modules/Customers/types/Customers.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { Vendor1099Service } from './Vendor1099.service';
import { ERRORS, VENDOR_1099_EXPORT_ABILITY } from './Vendor1099.constants';
import {
  EditAccountBoxesDto,
  EditVendorTaxProfileDto,
} from './dtos/Vendor1099.dto';

type AbilityRequest = Request & { ability?: Ability };

/** Evenbooks M7-3a: a vendor's 1099 flag and tax ID (always returned masked). */
@Controller('ob/vendors')
@ApiTags('Evenbooks - 1099')
@ApiCommonHeaders()
@SkipSerialize()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObVendorTaxProfileController {
  constructor(private readonly service: Vendor1099Service) {}

  @Get(':id/tax-profile')
  @RequirePermission(VendorAction.View, AbilitySubject.Vendor)
  @ApiOperation({
    operationId: 'getObVendorTaxProfile',
    summary: "The vendor's 1099 flag and masked tax ID.",
  })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.service.getTaxProfile(id);
  }

  @Put(':id/tax-profile')
  @RequirePermission(VendorAction.Edit, AbilitySubject.Vendor)
  @ApiOperation({
    operationId: 'editObVendorTaxProfile',
    summary:
      "Set the vendor's 1099 flag and tax ID (stored encrypted; null clears it).",
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditVendorTaxProfileDto,
  ) {
    return this.service.editTaxProfile(id, dto);
  }
}

/** Evenbooks M7-3a: 1099 boxes and the account-to-box map. */
@Controller('ob/1099')
@ApiTags('Evenbooks - 1099')
@ApiCommonHeaders()
@SkipSerialize()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class Ob1099SetupController {
  constructor(private readonly service: Vendor1099Service) {}

  @Get('boxes')
  @RequirePermission(VendorAction.View, AbilitySubject.Vendor)
  @ApiQuery({ name: 'year', required: true, type: Number })
  @ApiOperation({
    operationId: 'listOb1099Boxes',
    summary: '1099 box codes, names and the threshold for the tax year.',
  })
  boxes(@Query('year') year: string) {
    return this.service.getBoxes(year);
  }

  @Get('account-boxes')
  @RequirePermission(VendorAction.View, AbilitySubject.Vendor)
  @ApiOperation({
    operationId: 'getOb1099AccountBoxes',
    summary: 'Expense accounts mapped to 1099 boxes.',
  })
  getAccountBoxes() {
    return this.service.getAccountBoxes();
  }

  @Put('account-boxes')
  @RequirePermission(VendorAction.Edit, AbilitySubject.Vendor)
  @ApiOperation({
    operationId: 'editOb1099AccountBoxes',
    summary: 'Replace the whole account-to-box map.',
  })
  editAccountBoxes(@Body() dto: EditAccountBoxesDto) {
    return this.service.editAccountBoxes(dto);
  }
}

/** Evenbooks M7-3a: cash-basis 1099 summary, detail and CSV export. */
@Controller('ob/reports')
@ApiTags('Evenbooks - 1099')
@ApiCommonHeaders()
@SkipSerialize()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class Ob1099ReportsController {
  constructor(private readonly service: Vendor1099Service) {}

  @Get('1099-summary')
  @RequirePermission(
    ReportsAction.READ_VENDORS_TRANSACTIONS,
    AbilitySubject.Report,
  )
  @ApiQuery({ name: 'year', required: true, type: Number })
  @ApiQuery({
    name: 'include',
    required: false,
    enum: ['above_threshold', 'all'],
  })
  @ApiOperation({
    operationId: 'getOb1099Summary',
    summary:
      'Paid amounts per tracked vendor and 1099 box for a calendar year.',
  })
  summary(@Query('year') year: string, @Query('include') include?: string) {
    return this.service.summary(year, include);
  }

  @Get('1099-detail')
  @RequirePermission(
    ReportsAction.READ_VENDORS_TRANSACTIONS,
    AbilitySubject.Report,
  )
  @ApiQuery({ name: 'year', required: true, type: Number })
  @ApiQuery({ name: 'vendor_id', required: false, type: Number })
  @ApiOperation({
    operationId: 'getOb1099Detail',
    summary:
      'One row per payment line counted for 1099, plus the excluded ones.',
  })
  detail(@Query('year') year: string, @Query('vendor_id') vendorId?: string) {
    return this.service.detail(year, vendorId);
  }

  @Get('1099-summary/export')
  @RequirePermission(
    ReportsAction.READ_VENDORS_TRANSACTIONS,
    AbilitySubject.Report,
  )
  @ApiQuery({ name: 'year', required: true, type: Number })
  @ApiQuery({
    name: 'include',
    required: false,
    enum: ['above_threshold', 'all'],
  })
  @ApiQuery({ name: 'full_tax_ids', required: false, type: Boolean })
  @ApiOperation({
    operationId: 'exportOb1099Summary',
    summary:
      'The 1099 summary as CSV. Full tax IDs need the 1099 export permission; every export is audit-logged.',
  })
  async export(
    @Query('year') year: string,
    @Query('include') include: string | undefined,
    @Query('full_tax_ids') fullTaxIds: string | undefined,
    @Req() req: AbilityRequest,
    @Res() res: Response,
  ) {
    const full = fullTaxIds === 'true' || fullTaxIds === '1';
    if (
      full &&
      !req.ability?.can(VENDOR_1099_EXPORT_ABILITY, AbilitySubject.Vendor)
    ) {
      throw new ServiceError(
        ERRORS.EXPORT_FULL_TAX_IDS_FORBIDDEN,
        'You do not have permission to export full tax IDs.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
    const { filename, csv } = await this.service.exportSummary(
      year,
      include,
      full,
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    res.send(csv);
  }
}
