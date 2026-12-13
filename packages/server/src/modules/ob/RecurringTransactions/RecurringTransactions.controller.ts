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

  /** Writing a template, or posting from it, needs the Create ability on that transaction type. */
  private assertCanCreate(req: AbilityReq, txnType: string) {
    txnSpec(txnType);
    const subject = TXN_ENGINE[txnType as RecurringTxnType].subject;
    if (!req.ability?.can('Create', subject)) {
      throw new ForbiddenException(
        `You do not have permission to Create ${subject}`,
      );
    }
  }

  private async assertCanCreateFor(req: AbilityReq, id: number) {
    const t = await this.templates.mustFind(id);
    this.assertCanCreate(req, t.txnType);
  }

  @Get()
  @ApiOperation({
    operationId: 'obListRecurringTemplates',
    summary: 'Lists recurring templates.',
  })
  list(@Query() query: GetRecurringTemplatesQueryDto) {
    return this.templates.list(query);
  }

  @Get('reminders')
  @ApiOperation({
    operationId: 'obRecurringReminders',
    summary: 'Reminder templates whose remind date has come.',
  })
  reminders() {
    return this.templates.reminders();
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'obGetRecurringTemplate',
    summary: 'One recurring template with its transaction.',
  })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.templates.get(id);
  }

  @Get(':id/runs')
  @ApiOperation({
    operationId: 'obRecurringTemplateRuns',
    summary: 'Transactions generated from the template.',
  })
  runs(@Param('id', ParseIntPipe) id: number) {
    return this.templates.runs(id);
  }

  @Post()
  @ApiOperation({
    operationId: 'obCreateRecurringTemplate',
    summary: 'Creates a recurring template.',
  })
  create(@Body() dto: RecurringTemplateDto, @Req() req: AbilityReq) {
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
    await this.assertCanCreateFor(req, id);
    this.assertCanCreate(req, dto.txnType);
    return this.templates.edit(id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    operationId: 'obDeleteRecurringTemplate',
    summary: 'Deletes a template (its transactions stay).',
  })
  async delete(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanCreateFor(req, id);
    return this.templates.delete(id);
  }

  @Post(':id/pause')
  @ApiOperation({
    operationId: 'obPauseRecurringTemplate',
    summary: 'Pauses a template.',
  })
  async pause(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanCreateFor(req, id);
    return this.templates.pause(id);
  }

  @Post(':id/resume')
  @ApiOperation({
    operationId: 'obResumeRecurringTemplate',
    summary: 'Resumes a paused template.',
  })
  async resume(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanCreateFor(req, id);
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
    await this.assertCanCreateFor(req, id);
    return this.generator.use(id, dto?.date);
  }

  @Post(':id/run')
  @ApiOperation({
    operationId: 'obRunRecurringTemplate',
    summary:
      'Generates the next scheduled occurrence now and advances the schedule.',
  })
  async run(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityReq) {
    await this.assertCanCreateFor(req, id);
    return this.generator.runNext(id);
  }
}
