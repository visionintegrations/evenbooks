/**
 * Evenbooks (B4): fiscal year settings and the year-end equity split.
 */
import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { YearEndService } from './YearEnd.service';
import {
  FiscalYearQueryDto,
  SetFiscalYearDto,
  YearEndEquityQueryDto,
} from './YearEnd.dto';

@Controller('ob')
@ApiTags('Fiscal Year')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class YearEndController {
  constructor(private readonly yearEnd: YearEndService) {}

  @Get('fiscal-year')
  @ApiOperation({
    operationId: 'obGetFiscalYear',
    summary: 'Fiscal year start month and the fiscal periods around a date.',
  })
  async getFiscalYear(@Query() query: FiscalYearQueryDto) {
    return { data: await this.yearEnd.getFiscalYear(query.date) };
  }

  @Put('fiscal-year')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({
    operationId: 'obSetFiscalYear',
    summary: 'Set the first month of the fiscal year.',
  })
  async setFiscalYear(@Body() dto: SetFiscalYearDto) {
    return { data: await this.yearEnd.setStartMonth(dto.startMonth) };
  }

  @Get('year-end/equity')
  @RequirePermission(ReportsAction.READ_BALANCE_SHEET, AbilitySubject.Report)
  @ApiOperation({
    operationId: 'obGetYearEndEquity',
    summary:
      'Retained Earnings (including earlier fiscal years) and current fiscal-year Net Income on a date.',
  })
  async equity(@Query() query: YearEndEquityQueryDto) {
    const basis =
      query.accountingBasis === 'cash'
        ? AccountingBasis.Cash
        : AccountingBasis.Accrual;
    return {
      data: await this.yearEnd.equity(query.asOf, basis, query.branchesIds),
    };
  }
}
