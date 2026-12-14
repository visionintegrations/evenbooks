import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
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
  getList(@Query() query: GetBillableChargesQueryDto) {
    return this.charges.getList(query);
  }

  @Get(':id')
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'getObBillableCharge',
    summary: 'One billable charge.',
  })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.charges.getOne(id);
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
  get() {
    return this.settings.getSettings();
  }

  @Put('settings')
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({
    operationId: 'editObBillableSettings',
    summary: 'Edit billable expense settings.',
  })
  edit(@Body() dto: EditBillableSettingsDto) {
    return this.settings.editSettings(dto);
  }
}
