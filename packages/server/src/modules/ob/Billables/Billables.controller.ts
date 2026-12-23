import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Ability } from '@casl/ability';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { ToNumber } from '@/common/decorators/Validators';
import { parseBoolean } from '@/utils/parse-boolean';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import { BillableChargesService } from './BillableCharges.service';
import { ObMileageSubject } from '@/modules/ob/Mileage/mileage.abilities';

type AbilityReq = { ability?: Ability };

/** Source documents behind a charge: cost and source details need View on them. */
export const sourceViewer =
  (req: AbilityReq) =>
  (sourceType: string): boolean => {
    const subject =
      sourceType === 'expense'
        ? AbilitySubject.Expense
        : sourceType === 'bill'
          ? AbilitySubject.Bill
          : sourceType === 'trip'
            ? ObMileageSubject
            : null;
    return subject ? Boolean(req?.ability?.can('View', subject)) : true;
  };

/** Billable settings are read by invoice, expense and bill forms: any of those View abilities. */
export const canReadBillableSettings = (req: AbilityReq) =>
  [
    AbilitySubject.SaleInvoice,
    AbilitySubject.Expense,
    AbilitySubject.Bill,
  ].some((s) => Boolean(req?.ability?.can('View', s)));
import { BillableSettingsService } from './BillableSettings.service';

export class GetBillableChargesQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @IsIn(['unbilled', 'billed'])
  @ApiPropertyOptional({ enum: ['unbilled', 'billed'] })
  status?: 'unbilled' | 'billed';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  invoiceId?: number;
}

export class EditBillableSettingsDto {
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, false))
  @ApiPropertyOptional({ description: 'Billable expenses on/off' })
  enabled?: boolean;

  @IsOptional()
  @ToNumber()
  @IsNumber()
  @Min(0)
  @Max(1000)
  @ApiPropertyOptional({ description: 'Default markup percent (0-1000)' })
  defaultMarkupPercent?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Income account for billable lines' })
  incomeAccountId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description: 'Markup account (defaults to the income account)',
  })
  markupAccountId?: number | null;
}

/** Evenbooks M7-3b: billable charges (the invoice drawer source). */
@Controller('ob/billable-charges')
@ApiTags('Evenbooks - Billable expenses')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBillableChargesController {
  constructor(private readonly charges: BillableChargesService) {}

  @Get()
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'listObBillableCharges',
    summary: 'List billable charges (filter by customer and status).',
  })
  getList(@Query() query: GetBillableChargesQueryDto, @Req() req: AbilityReq) {
    return this.charges.getList(query, sourceViewer(req));
  }

  @Get(':id')
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'getObBillableCharge',
    summary: 'One billable charge.',
  })
  getOne(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    return this.charges.getOne(id, sourceViewer(req));
  }
}

/** Evenbooks M7-3b: billable expense settings (Settings → Expenses). */
@Controller('ob/billable')
@ApiTags('Evenbooks - Billable expenses')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBillableSettingsController {
  constructor(private readonly settings: BillableSettingsService) {}

  @Get('settings')
  @ApiOperation({
    operationId: 'getObBillableSettings',
    summary: 'Billable expense settings.',
  })
  get(@Req() req: AbilityReq) {
    // RequirePermission is all-of; this route needs any one of the three View abilities.
    if (!canReadBillableSettings(req)) throw new ForbiddenException();
    return this.settings.getSettings();
  }

  @Put('settings')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({
    operationId: 'editObBillableSettings',
    summary: 'Edit billable expense settings.',
  })
  edit(@Body() dto: EditBillableSettingsDto) {
    return this.settings.editSettings(dto);
  }
}
