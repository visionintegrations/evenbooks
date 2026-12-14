import {
  Body,
  Controller,
  Delete,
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
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Ability } from '@casl/ability';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { RecurringTemplatesService } from './RecurringTemplates.service';
import { RecurringGenerator } from './RecurringGenerator.service';
import {
  GetRecurringTemplatesQueryDto,
  RecurringTemplateDto,
  UseRecurringTemplateDto,
} from './dtos/RecurringTemplate.dto';
import { TXN_ENGINE } from './TxnEngineBindings';
import { RecurringTxnType } from './RecurringTransactions.types';
import { txnSpec } from './txn-types';

type AbilityReq = { ability?: Ability };
type Action = 'View' | 'Create' | 'Edit' | 'Delete';

/**
 * Evenbooks B4: recurring transactions for every type (QBO "Recurring transactions").
 * See docs/evenbooks/design/b4-recurring.md.
 */
@Controller('ob/recurring-transactions')
@ApiTags('Evenbooks - Recurring transactions')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObRecurringTransactionsController {
  constructor(
    private readonly templates: RecurringTemplatesService,
    private readonly generator: RecurringGenerator,
  ) {}

  /** Throws 403 unless the caller has `action` on the transaction type's engine subject. */
  private assertCan(req: AbilityReq, action: Action, txnType: string) {
    txnSpec(txnType);
    const subject = TXN_ENGINE[txnType as RecurringTxnType].subject;
    if (!req.ability?.can(action, subject)) {
      throw new ForbiddenException(
        `You do not have permission to ${action} ${subject}`,
      );
    }
  }

  /** Writing a template, or posting from it, needs the Create ability on that transaction type. */
  private assertCanCreate(req: AbilityReq, txnType: string) {
    this.assertCan(req, 'Create', txnType);
  }

  /** Loads the template and checks `action` on its type; returns the template. */
  private async assertCanFor(req: AbilityReq, id: number, action: Action) {
    const t = await this.templates.mustFind(id);
    this.assertCan(req, action, t.txnType);
    return t;
  }

  /** Reading needs the View ability on the template's type: lists show only the types the caller can view. */
  private viewable<T extends { txnType: string }>(req: AbilityReq, rows: T[]) {
    return rows.filter((r) =>
      req.ability?.can(
        'View',
        TXN_ENGINE[r.txnType as RecurringTxnType]?.subject,
      ),
    );
  }

  @Get()
  @ApiOperation({
    operationId: 'obListRecurringTemplates',
    summary: 'Lists recurring templates.',
  })
  async list(
    @Query() query: GetRecurringTemplatesQueryDto,
    @Req() req: AbilityReq,
  ) {
    return this.viewable(req, await this.templates.list(query));
  }

  @Get('reminders')
  @ApiOperation({
    operationId: 'obRecurringReminders',
    summary: 'Reminder templates whose remind date has come.',
  })
  async reminders(@Req() req: AbilityReq) {
    return this.viewable(req, await this.templates.reminders());
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'obGetRecurringTemplate',
    summary: 'One recurring template with its transaction.',
  })
  async get(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanFor(req, id, 'View');
    return this.templates.get(id);
  }

  @Get(':id/runs')
  @ApiOperation({
    operationId: 'obRecurringTemplateRuns',
    summary: 'Transactions generated from the template.',
  })
  async runs(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanFor(req, id, 'View');
    return this.templates.runs(id);
  }

  @Post()
  @ApiOperation({
    operationId: 'obCreateRecurringTemplate',
    summary: 'Creates a recurring template.',
  })
  async create(@Body() dto: RecurringTemplateDto, @Req() req: AbilityReq) {
    this.assertCanCreate(req, dto.txnType);
    return this.templates.create(dto);
  }

  @Put(':id')
  @ApiOperation({
    operationId: 'obEditRecurringTemplate',
    summary: 'Edits a recurring template.',
  })
  async edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecurringTemplateDto,
    @Req() req: AbilityReq,
  ) {
    // The editor takes the template over (and an edit can reactivate a completed one), so editing
    // needs Edit and Create on the type, and on the new type when the edit changes it.
    const t = await this.assertCanFor(req, id, 'Edit');
    this.assertCanCreate(req, t.txnType);
    if (dto.txnType !== t.txnType) {
      this.assertCan(req, 'Edit', dto.txnType);
      this.assertCanCreate(req, dto.txnType);
    }
    return this.templates.edit(id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    operationId: 'obDeleteRecurringTemplate',
    summary: 'Deletes a template (its transactions stay).',
  })
  async delete(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanFor(req, id, 'Delete');
    return this.templates.delete(id);
  }

  @Post(':id/pause')
  @ApiOperation({
    operationId: 'obPauseRecurringTemplate',
    summary: 'Pauses a template.',
  })
  async pause(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanFor(req, id, 'Edit');
    return this.templates.pause(id);
  }

  @Post(':id/resume')
  @ApiOperation({
    operationId: 'obResumeRecurringTemplate',
    summary: 'Resumes a paused template.',
  })
  async resume(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    // The resumer takes the template over (it generates under their permission from now on),
    // so they need Create on the type as well as Edit.
    const t = await this.assertCanFor(req, id, 'Edit');
    this.assertCanCreate(req, t.txnType);
    return this.templates.resume(id);
  }

  @Post(':id/use')
  @ApiOperation({
    operationId: 'obUseRecurringTemplate',
    summary:
      'Creates one transaction from the template now; the schedule is unchanged.',
  })
  async use(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UseRecurringTemplateDto,
    @Req() req: AbilityReq,
  ) {
    await this.assertCanFor(req, id, 'Create');
    return this.generator.use(id, dto?.date);
  }

  @Post(':id/run')
  @ApiOperation({
    operationId: 'obRunRecurringTemplate',
    summary:
      'Generates the next scheduled occurrence now and advances the schedule.',
  })
  async run(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanFor(req, id, 'Create');
    return this.generator.runNext(id);
  }
}
