import {
  Body,
  Controller,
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
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CashflowAction } from '@/modules/BankingTransactions/types/BankingTransactions.types';
import { MatchBankTransactions } from '@/modules/BankingMatching/commands/MatchTransactions';
import { BankFeedImportService } from './BankFeedImport.service';
import { BankFeedPostingService } from './BankFeedPosting.service';
import { BankFeedQueryService } from './BankFeedQuery.service';
import { BankFeedRulesApplier } from './BankFeedRulesApplier.service';
import { BankRuleSettingsService } from './BankRuleSettings.service';
import { ReconcileExtrasService } from './ReconcileExtras.service';
import { BankFeedProviderRegistry } from './providers/BankFeedProviderRegistry';
import {
  AddBankLineDto,
  BankLineIdsDto,
  BankRuleSettingsDto,
  GetBankFeedQueryDto,
  ImportStatementDto,
  MatchBankLineDto,
  ReconcileAdjustmentDto,
  TestBankRuleDto,
  TransferBankLineDto,
} from './dtos/BankFeed.dto';

/** Evenbooks C1: bank feed (file import, For review / Categorized / Excluded, add, split, transfer, match). */
@Controller('ob/bank-feed')
@ApiTags('Evenbooks - Bank feed')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBankFeedController {
  constructor(
    private readonly providers: BankFeedProviderRegistry,
    private readonly imports: BankFeedImportService,
    private readonly query: BankFeedQueryService,
    private readonly postings: BankFeedPostingService,
    private readonly rules: BankFeedRulesApplier,
    private readonly matcher: MatchBankTransactions,
  ) {}

  @Get('providers')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedProviders',
    summary: 'Bank feed providers (file, aggregators).',
  })
  getProviders() {
    return { providers: this.providers.describe() };
  }

  @Get('accounts')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedAccounts',
    summary: 'Bank account cards with the For review count.',
  })
  getAccounts() {
    return this.query.accounts();
  }

  @Post('imports/preview')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedImportPreview',
    summary: 'Parse a statement file without saving.',
  })
  preview(@Body() dto: ImportStatementDto) {
    return this.imports.preview(dto);
  }

  @Post('imports')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedImport',
    summary: 'Import a statement file (CSV, OFX, QFX, QBO).',
  })
  importFile(@Body() dto: ImportStatementDto) {
    return this.imports.import(dto);
  }

  @Get('imports')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedImports',
    summary: 'Import history.',
  })
  listImports(@Query('account_id') accountId?: string) {
    return this.imports.list(accountId ? Number(accountId) : undefined);
  }

  @Get('transactions')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedTransactions',
    summary: 'Bank lines of one account in a tab.',
  })
  getTransactions(@Query() q: GetBankFeedQueryDto) {
    return this.query.transactions(q.accountId, q.status ?? 'review');
  }

  @Post('transactions/accept')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedAccept',
    summary: 'Accept the rule suggestions of the given lines.',
  })
  accept(@Body() dto: BankLineIdsDto) {
    return this.rules.accept(dto.ids);
  }

  @Get('transactions/:id/matches')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedMatches',
    summary: 'Records that can match the line.',
  })
  getMatches(@Param('id', ParseIntPipe) id: number) {
    return this.query.matches(id);
  }

  @Post('transactions/:id/add')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedAdd',
    summary: 'Add as expense / deposit (one category or split).',
  })
  add(@Param('id', ParseIntPipe) id: number, @Body() dto: AddBankLineDto) {
    return this.postings.add(id, dto);
  }

  @Post('transactions/:id/transfer')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedTransfer',
    summary: 'Record as transfer.',
  })
  transfer(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TransferBankLineDto,
  ) {
    return this.postings.transfer(id, dto);
  }

  @Post('transactions/:id/match')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedMatch',
    summary: 'Match the line to existing records.',
  })
  async match(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MatchBankLineDto,
  ) {
    await this.matcher.matchTransaction(id, dto.matches);
    return { id, status: 'categorized' };
  }

  @Post('transactions/:id/undo')
  @RequirePermission(CashflowAction.Delete, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedUndo',
    summary: 'Undo (back to For review). Voids, never deletes.',
  })
  undo(@Param('id', ParseIntPipe) id: number) {
    return this.postings.undo(id);
  }

  @Get('postings/:id')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankFeedPosting',
    summary: 'A bank feed posting with its lines.',
  })
  getPosting(@Param('id', ParseIntPipe) id: number) {
    return this.postings.getPosting(id);
  }
}

/** Evenbooks C1: QuickBooks rule options (auto-add, exclude, split, Class/Location) and Test rule. */
@Controller('ob/bank-rules')
@ApiTags('Evenbooks - Bank feed')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBankRulesController {
  constructor(private readonly settings: BankRuleSettingsService) {}

  @Get()
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankRules',
    summary: 'Rules in priority order with their settings.',
  })
  list() {
    return this.settings.list();
  }

  @Post('test')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankRuleTest',
    summary: 'Count the For review lines the conditions match.',
  })
  test(@Body() dto: TestBankRuleDto) {
    return this.settings.test(dto);
  }

  @Get(':id/settings')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankRuleSettings',
    summary: 'Settings of one rule.',
  })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.settings.get(id);
  }

  @Put(':id/settings')
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obBankRuleSettingsSave',
    summary: 'Save the settings of one rule.',
  })
  save(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: BankRuleSettingsDto,
  ) {
    return this.settings.save(id, dto);
  }
}

/** Evenbooks C1: reconcile service charge / interest and the reconciliation report. */
@Controller('ob/reconciliations')
@ApiTags('Evenbooks - Bank feed')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObReconciliationsController {
  constructor(private readonly extras: ReconcileExtrasService) {}

  @Post(':id/adjustments')
  @RequirePermission(CashflowAction.Reconcile, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obReconcileAdjustments',
    summary: 'Post service charge / interest earned.',
  })
  adjust(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReconcileAdjustmentDto,
  ) {
    return this.extras.addAdjustments(id, dto);
  }

  @Get(':id/report')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    operationId: 'obReconcileReport',
    summary: 'Reconciliation report.',
  })
  report(@Param('id', ParseIntPipe) id: number) {
    return this.extras.report(id);
  }
}
