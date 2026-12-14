import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { Knex } from 'knex';
import {
  RequirePermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { TaxRateAction } from '@/modules/TaxRates/TaxRates.types';
import { CashflowAction } from '@/modules/BankingTransactions/types/BankingTransactions.types';
import { ManualJournalAction } from '@/modules/ManualJournals/types/ManualJournals.types';
import {
  Idempotent,
  IdempotencyTransaction,
} from '@/modules/Idempotency/Idempotency.decorator';
import { SalesTaxFeatureGuard } from '@/modules/TaxRates/SalesTaxFeatureGuard';
import { RequireSubscriptionFeature } from '@/modules/Subscription/decorators/RequireSubscriptionFeature.decorator';
import { SubscriptionFeature } from '@/modules/Subscription/SubscriptionFeatures';
import { SalesTaxService } from './SalesTax.service';
import { TaxDocType } from './SalesTax.utils';
import {
  AssignRateAgencyDto,
  CreateCombinedRateDto,
  CreateTaxAdjustmentDto,
  CreateTaxAgencyDto,
  CreateTaxPaymentDto,
  EditCombinedRateDto,
  EditTaxAgencyDto,
  GetTaxPaymentsQueryDto,
  LiabilityQueryDto,
  PeriodActionDto,
  PeriodsQueryDto,
  VoidTaxPaymentDto,
} from './dtos/SalesTax.dto';

const S = AbilitySubject.TaxRate;

/**
 * The second permission voiding needs, by kind: a payment moved money out of a bank
 * (Cashflow Delete), an adjustment is a journal entry (ManualJournal Delete).
 */
export function voidAbilityFor(type: TaxDocType) {
  return type === 'adjustment'
    ? {
        ability: ManualJournalAction.Delete,
        subject: AbilitySubject.ManualJournal,
      }
    : { ability: CashflowAction.Delete, subject: AbilitySubject.Cashflow };
}

/** Evenbooks C2: sales tax centre (agencies, combined rates, liability, filing, payments). */
@Controller('ob/sales-tax')
@ApiTags('Evenbooks - Sales tax')
@RequireSubscriptionFeature(SubscriptionFeature.SalesTax)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard, SalesTaxFeatureGuard)
export class ObSalesTaxController {
  constructor(private readonly salesTax: SalesTaxService) {}

  @Get('agencies')
  @RequirePermission(TaxRateAction.VIEW, S)
  getAgencies() {
    return this.salesTax.getAgencies();
  }

  @Get('agencies/:id')
  @RequirePermission(TaxRateAction.VIEW, S)
  getAgency(@Param('id', ParseIntPipe) id: number) {
    return this.salesTax.getAgency(id);
  }

  @Post('agencies')
  @RequirePermission(TaxRateAction.CREATE, S)
  @ApiOperation({ summary: 'Create a tax agency.' })
  createAgency(@Body() dto: CreateTaxAgencyDto) {
    return this.salesTax.createAgency(dto);
  }

  @Put('agencies/:id')
  @RequirePermission(TaxRateAction.EDIT, S)
  editAgency(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditTaxAgencyDto,
  ) {
    return this.salesTax.editAgency(id, dto);
  }

  @Get('agencies/:id/periods')
  @RequirePermission(TaxRateAction.VIEW, S)
  @ApiOperation({ summary: "The agency's filing periods with amounts." })
  getPeriods(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PeriodsQueryDto,
  ) {
    return this.salesTax.getPeriods(id, query);
  }

  @Post('agencies/:id/periods/file')
  @RequirePermission(TaxRateAction.EDIT, S)
  @ApiOperation({ summary: 'Mark a filing period filed (snapshot amounts).' })
  file(@Param('id', ParseIntPipe) id: number, @Body() dto: PeriodActionDto) {
    return this.salesTax.fileReturn(id, dto.periodStart);
  }

  @Post('agencies/:id/periods/unfile')
  @RequirePermission(TaxRateAction.EDIT, S)
  unfile(@Param('id', ParseIntPipe) id: number, @Body() dto: PeriodActionDto) {
    return this.salesTax.unfileReturn(id, dto.periodStart);
  }

  @Get('rates')
  @RequirePermission(TaxRateAction.VIEW, S)
  @ApiOperation({ summary: 'Every tax rate with its agency and components.' })
  getRates() {
    return this.salesTax.getRates();
  }

  @Put('rates/:taxRateId/agency')
  @RequirePermission(TaxRateAction.EDIT, S)
  assignRateAgency(
    @Param('taxRateId', ParseIntPipe) taxRateId: number,
    @Body() dto: AssignRateAgencyDto,
  ) {
    return this.salesTax.assignRateAgency(taxRateId, dto);
  }

  @Get('combined-rates')
  @RequirePermission(TaxRateAction.VIEW, S)
  getCombinedRates() {
    return this.salesTax.getCombinedRates();
  }

  @Get('combined-rates/:id')
  @RequirePermission(TaxRateAction.VIEW, S)
  getCombinedRate(@Param('id', ParseIntPipe) id: number) {
    return this.salesTax.getCombinedRate(id);
  }

  @Post('combined-rates')
  @RequirePermission(TaxRateAction.CREATE, S)
  @ApiOperation({ summary: 'Create a combined rate from component rates.' })
  createCombinedRate(@Body() dto: CreateCombinedRateDto) {
    return this.salesTax.createCombinedRate(dto);
  }

  @Put('combined-rates/:id')
  @RequirePermission(TaxRateAction.EDIT, S)
  editCombinedRate(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditCombinedRateDto,
  ) {
    return this.salesTax.editCombinedRate(id, dto);
  }

  @Get('liability')
  @RequirePermission(TaxRateAction.VIEW, S)
  @ApiOperation({
    summary:
      'Sales tax liability report: collected, adjusted, paid and owed per agency.',
  })
  getLiability(@Query() query: LiabilityQueryDto) {
    return this.salesTax.getLiability(query);
  }

  @Get('payments')
  @RequirePermission(TaxRateAction.VIEW, S)
  getPayments(@Query() query: GetTaxPaymentsQueryDto) {
    return this.salesTax.getPayments(query);
  }

  @Get('payments/:id')
  @RequirePermission(TaxRateAction.VIEW, S)
  getPayment(@Param('id', ParseIntPipe) id: number) {
    return this.salesTax.getPayment(id);
  }

  @Post('payments')
  @Idempotent()
  // A tax payment moves money out of a bank account.
  @RequirePermissions(
    { ability: TaxRateAction.CREATE, subject: S },
    { ability: CashflowAction.Create, subject: AbilitySubject.Cashflow },
  )
  // Plus TaxRate Edit when `fileReturn` is set: filing a period is what the dedicated
  // file endpoint guards with Edit, so this route must not be a way around it.
  @ApiOperation({ summary: 'Record a sales tax payment to an agency.' })
  createPayment(
    @Body() dto: CreateTaxPaymentDto,
    @Req() req: Request,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    const ability = (req as any).ability;
    return this.salesTax.createPayment(
      dto,
      () => {
        if (!ability?.can(TaxRateAction.EDIT, S)) {
          throw new ForbiddenException(
            `You do not have permission to edit ${S}`,
          );
        }
      },
      trx,
    );
  }

  @Post('adjustments')
  @Idempotent()
  // An adjustment posts a journal entry to the GL.
  @RequirePermissions(
    { ability: TaxRateAction.CREATE, subject: S },
    {
      ability: ManualJournalAction.Create,
      subject: AbilitySubject.ManualJournal,
    },
  )
  @ApiOperation({ summary: 'Record a sales tax adjustment.' })
  createAdjustment(
    @Body() dto: CreateTaxAdjustmentDto,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    return this.salesTax.createAdjustment(dto, trx);
  }

  @Post('payments/:id/void')
  // Plus Cashflow Delete (payment) or ManualJournal Delete (adjustment), checked once the
  // record is loaded: see voidAbilityFor.
  @RequirePermission(TaxRateAction.DELETE, S)
  @ApiOperation({ summary: 'Void a tax payment or adjustment (reverses it).' })
  voidPayment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidTaxPaymentDto,
    @Req() req: Request,
  ) {
    const ability = (req as any).ability;
    return this.salesTax.voidPayment(id, dto, (type) => {
      const need = voidAbilityFor(type);
      if (!ability?.can(need.ability, need.subject)) {
        throw new ForbiddenException(
          `You do not have permission to delete ${need.subject}`,
        );
      }
    });
  }
}
