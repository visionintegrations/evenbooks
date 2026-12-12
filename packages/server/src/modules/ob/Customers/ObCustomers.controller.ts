import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import {
  RequirePermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { PaymentTermsService } from './PaymentTerms.service';
import { CustomerProfilesService } from './CustomerProfiles.service';
import { CustomerRollupReportsService } from './CustomerRollupReports.service';
import {
  CreatePaymentTermDto,
  CreditCheckQueryDto,
  DueDatePreviewQueryDto,
  EditCustomerProfileDto,
  EditPaymentTermDto,
  GetPaymentTermsQueryDto,
  RollupReportQueryDto,
} from './dtos/ObCustomers.dto';

/** Evenbooks A4: payment terms list. */
@Controller('ob/payment-terms')
@ApiTags('Evenbooks - Payment terms')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObPaymentTermsController {
  constructor(private readonly terms: PaymentTermsService) {}

  @Get()
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({ summary: 'List payment terms.' })
  getTerms(@Query() query: GetPaymentTermsQueryDto) {
    return this.terms.getTerms(query);
  }

  @Get(':id')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  getTerm(@Param('id', ParseIntPipe) id: number) {
    return this.terms.getTerm(id);
  }

  @Get(':id/due-date')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({ summary: 'Preview the due date a term gives for a date.' })
  previewDueDate(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: DueDatePreviewQueryDto,
  ) {
    return this.terms.previewDueDate(id, query.date);
  }

  @Post()
  @RequirePermission(CustomerAction.Edit, AbilitySubject.Customer)
  createTerm(@Body() dto: CreatePaymentTermDto) {
    return this.terms.createTerm(dto);
  }

  @Put(':id')
  @RequirePermission(CustomerAction.Edit, AbilitySubject.Customer)
  editTerm(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditPaymentTermDto,
  ) {
    return this.terms.editTerm(id, dto);
  }

  @Delete(':id')
  @RequirePermission(CustomerAction.Edit, AbilitySubject.Customer)
  deleteTerm(@Param('id', ParseIntPipe) id: number) {
    return this.terms.deleteTerm(id);
  }
}

/** Evenbooks A4: customer profile (terms, sub-customer, tax exemption, credit limit). */
@Controller('ob/customers')
@ApiTags('Evenbooks - Customers')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCustomerProfilesController {
  constructor(private readonly profiles: CustomerProfilesService) {}

  @Get(':id/profile')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  getProfile(@Param('id', ParseIntPipe) id: number) {
    return this.profiles.getProfile(id);
  }

  @Put(':id/profile')
  @RequirePermission(CustomerAction.Edit, AbilitySubject.Customer)
  editProfile(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditCustomerProfileDto,
  ) {
    return this.profiles.editProfile(id, dto);
  }

  @Get(':id/credit-check')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({
    summary: 'Credit-limit warnings for a new amount (never blocks).',
  })
  creditCheck(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: CreditCheckQueryDto,
  ) {
    return this.profiles.creditCheck(id, query.amount || 0);
  }
}

/** Evenbooks A4: customer reports with sub-customers rolled up under parents. */
@Controller('ob/reports')
@ApiTags('Evenbooks - Reports')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCustomerReportsController {
  constructor(private readonly reports: CustomerRollupReportsService) {}

  // Same Report permission as the engine's report, plus customer view (the
  // roll-up also exposes the customer hierarchy).
  @Get('customer-balance-summary')
  @RequirePermissions(
    {
      ability: ReportsAction.READ_CUSTOMERS_SUMMARY_BALANCE,
      subject: AbilitySubject.Report,
    },
    { ability: CustomerAction.View, subject: AbilitySubject.Customer },
  )
  customerBalanceSummary(@Query() query: RollupReportQueryDto) {
    return this.reports.customerBalanceSummary(query);
  }

  @Get('receivable-aging-summary')
  @RequirePermissions(
    {
      ability: ReportsAction.READ_AR_AGING_SUMMARY,
      subject: AbilitySubject.Report,
    },
    { ability: CustomerAction.View, subject: AbilitySubject.Customer },
  )
  receivableAgingSummary(@Query() query: RollupReportQueryDto) {
    return this.reports.receivableAgingSummary(query);
  }
}
