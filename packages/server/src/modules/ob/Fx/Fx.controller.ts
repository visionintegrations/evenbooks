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
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { ManualJournalAction } from '@/modules/ManualJournals/types/ManualJournals.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { FxRatesService } from './FxRates.service';
import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import { fxError } from './fx.errors';
import { toIsoDate } from './fx-dates';
import { FxSettingsService } from './FxSettings.service';
import { FxRevaluationService } from './FxRevaluation.service';
import {
  CreateExchangeRateDto,
  CreateFxRevaluationDto,
  EditExchangeRateDto,
  ListExchangeRatesQueryDto,
  ListFxRevaluationsQueryDto,
  RealizedGainLossQueryDto,
  UnrealizedGainLossQueryDto,
  parseRatesInput,
} from './dtos/Fx.dto';

/** Evenbooks M8-FX: stored exchange rates. */
@Controller('ob/fx/rates')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxRatesController {
  constructor(
    private readonly rates: FxRatesService,
    private readonly resolver: ExchangeRateResolver,
  ) {}

  /** Slice 3: the rate a form pre-fills (same access as the list). */
  @Get('resolve')
  @ApiOperation({
    summary:
      'The latest stored rate on or before a date: ?currency_code=EUR&date=YYYY-MM-DD -> {currency_code, date, rate, rate_date}. None: 400 EXCHANGE_RATE_REQUIRED.',
  })
  async resolve(@Query() query: Record<string, any>) {
    const code = String(query?.currencyCode ?? query?.currency_code ?? '')
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) {
      throw fxError('CURRENCY_NOT_FOUND', 'Send currency_code (3 letters).', {
        currencyCode: code || null,
      });
    }
    const date = toIsoDate(query?.date);
    const { rate, rateDate } = await this.resolver.resolveDetail(code, date);
    return { currency_code: code, date, rate, rate_date: rateDate };
  }

  @Get()
  @ApiOperation({
    summary: 'List stored exchange rates (newest first per currency).',
  })
  list(@Query() query: ListExchangeRatesQueryDto) {
    return this.rates.list(query);
  }

  @Post()
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({ summary: 'Store a rate for a currency on a date.' })
  create(@Body() dto: CreateExchangeRateDto) {
    return this.rates.create(dto);
  }

  @Put(':id')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({ summary: 'Edit a stored rate.' })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditExchangeRateDto,
  ) {
    return this.rates.edit(id, dto);
  }

  @Delete(':id')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({ summary: 'Delete a stored rate no transaction uses.' })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.rates.delete(id);
  }
}

/** Evenbooks M8-FX: the multi-currency switch. */
@Controller('ob/fx/settings')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxSettingsController {
  constructor(private readonly settings: FxSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Multi-currency switch and home currency.' })
  get() {
    return this.settings.get();
  }

  @Post('enable')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({ summary: 'Turn multi-currency on.' })
  enable() {
    return this.settings.enable();
  }

  @Post('disable')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({
    summary:
      'Turn multi-currency off (refused once foreign contacts or accounts exist).',
  })
  disable() {
    return this.settings.disable();
  }
}

/** Evenbooks M8-FX R8: revaluation of open foreign balances (auto-reversing journal). */
@Controller('ob/fx/revaluations')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxRevaluationsController {
  constructor(private readonly revaluations: FxRevaluationService) {}

  @Get()
  @RequirePermission(ReportsAction.READ_JOURNAL, AbilitySubject.Report)
  @ApiOperation({ summary: 'List revaluation runs (newest first).' })
  list(@Query() query: ListFxRevaluationsQueryDto) {
    return this.revaluations.list(query);
  }

  @Get(':id')
  @RequirePermission(ReportsAction.READ_JOURNAL, AbilitySubject.Report)
  @ApiOperation({ summary: 'One revaluation run with its lines.' })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.revaluations.get(id);
  }

  /** A revaluation posts journals: it needs the journal create permission too. */
  @Post()
  @RequirePermissions(
    {
      ability: PreferencesAction.ManageAccountingSettings,
      subject: AbilitySubject.Preferences,
    },
    {
      ability: ManualJournalAction.Create,
      subject: AbilitySubject.ManualJournal,
    },
  )
  @ApiOperation({
    summary:
      'Revalue open foreign balances at a date; reverses the next day. Re-running a date voids the earlier run.',
  })
  create(@Body() dto: CreateFxRevaluationDto) {
    return this.revaluations.create({
      date: dto.date,
      rates: parseRatesInput(dto.rates),
    });
  }

  /** Voiding reverses posted journals: it needs the journal delete permission too. */
  @Post(':id/void')
  @RequirePermissions(
    {
      ability: PreferencesAction.ManageAccountingSettings,
      subject: AbilitySubject.Preferences,
    },
    {
      ability: ManualJournalAction.Delete,
      subject: AbilitySubject.ManualJournal,
    },
  )
  @ApiOperation({ summary: 'Void a revaluation (reversing entries, kept).' })
  void(@Param('id', ParseIntPipe) id: number) {
    return this.revaluations.void(id);
  }
}

/** Evenbooks M8-FX: realized and unrealized exchange gain/loss reports (home currency). */
@Controller('ob/fx/reports')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxReportsController {
  constructor(private readonly revaluations: FxRevaluationService) {}

  @Get('realized-gain-loss')
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Realized exchange gain/loss in a date range, by transaction type (revaluations excluded).',
  })
  realized(@Query() query: RealizedGainLossQueryDto) {
    return this.revaluations.realized(query);
  }

  @Get('unrealized-gain-loss')
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Unrealized exchange gain/loss of open foreign balances at a date (not posted), with the posted run of that date.',
  })
  unrealized(@Query() query: UnrealizedGainLossQueryDto) {
    return this.revaluations.unrealized({
      asOfDate: query.asOfDate,
      rates: parseRatesInput(query.rates),
    });
  }
}
