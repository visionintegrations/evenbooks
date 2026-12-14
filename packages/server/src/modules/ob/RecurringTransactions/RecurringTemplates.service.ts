import { Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { ObRecurringRun } from './models/ObRecurringRun.model';
import {
  GetRecurringTemplatesQueryDto,
  RecurringTemplateDto,
} from './dtos/RecurringTemplate.dto';
import {
  Frequency,
  isDuplicateKey,
  RecurringError,
  recurringError,
  RecurringTxnType,
  ScheduleType,
} from './RecurringTransactions.types';
import {
  initialState,
  intervalLabel,
  Schedule,
  shiftDays,
  toDateString,
  validateSchedule,
} from './schedule';
import {
  assertJournalBalanced,
  buildOccurrencePayload,
  fromMilli,
  generatedNumber,
  normaliseTemplatePayload,
  payloadContactId,
  payloadTotalMilli,
  toMilli,
  txnSpec,
} from './txn-types';
import { TXN_ENGINE } from './TxnEngineBindings';
import { validatePayload } from './EngineTxnCreator.service';
import { RecurringClock } from './RecurringClock.service';
import { RecurringQueue } from './RecurringQueue.service';
import { scheduleOf } from './RecurringGenerator.service';

/** Evenbooks B4: create, edit, list, pause/resume and delete recurring templates. */
@Injectable()
export class RecurringTemplatesService {
  constructor(
    @Inject(ObRecurringTemplate.name)
    private readonly templateModel: TenantModelProxy<
      typeof ObRecurringTemplate
    >,
    @Inject(ObRecurringRun.name)
    private readonly runModel: TenantModelProxy<typeof ObRecurringRun>,
    private readonly clock: RecurringClock,
    private readonly queue: RecurringQueue,
    private readonly cls: ClsService,
  ) {}

  // ---- reads ----

  async list(query: GetRecurringTemplatesQueryDto = {}) {
    const q = this.baseQuery().orderBy('ob_recurring_templates.name', 'asc');
    if (query.txnType)
      q.where('ob_recurring_templates.txn_type', query.txnType);
    if (query.scheduleType) {
      q.where('ob_recurring_templates.schedule_type', query.scheduleType);
    }
    if (query.status) q.where('ob_recurring_templates.status', query.status);
    const rows = await q;
    return rows.map((t) => this.present(t, false));
  }

  /** Active Reminder templates whose remind date has come. */
  async reminders() {
    const today = await this.clock.today();
    const rows = await this.baseQuery()
      .where('ob_recurring_templates.schedule_type', 'reminder')
      .where('ob_recurring_templates.status', 'active')
      .whereNotNull('ob_recurring_templates.trigger_date')
      .where('ob_recurring_templates.trigger_date', '<=', today)
      .orderBy('ob_recurring_templates.next_date', 'asc');
    return rows.map((t) => this.present(t, false));
  }

  async get(id: number) {
    return this.present(await this.mustFind(id), true);
  }

  async runs(id: number) {
    await this.mustFind(id);
    const rows = await this.runModel()
      .query()
      .where({ templateId: id })
      .orderBy('id', 'desc')
      .limit(500);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      occurrenceDate: toDateString(r.occurrenceDate),
      txnType: r.txnType,
      txnId: r.txnId,
      createdAt: r.createdAt,
    }));
  }

  // ---- writes ----

  async create(dto: RecurringTemplateDto) {
    const today = await this.clock.today();
    const fields = await this.prepare(dto, today);
    const state = initialState(fields.schedule, today);
    let id: number;
    try {
      const row = await this.templateModel()
        .query()
        .insert({
          ...fields.row,
          status: state.status,
          nextDate: state.nextDate,
          triggerDate: state.triggerDate,
          occurrencesCount: 0,
          failureCount: 0,
          createdBy: this.cls.get<number>('userId') ?? null,
        } as any);
      id = row.id;
    } catch (e) {
      if (isDuplicateKey(e)) throw recurringError(RecurringError.NAME_EXISTS);
      throw e;
    }
    await this.triggerIfDue(
      fields.schedule.scheduleType,
      state.triggerDate,
      today,
    );
    return this.get(id);
  }

  async edit(id: number, dto: RecurringTemplateDto) {
    const old = await this.mustFind(id);
    const today = await this.clock.today();
    const fields = await this.prepare(dto, today, id);
    const scheduleChanged =
      JSON.stringify(scheduleKey(scheduleOf(old))) !==
      JSON.stringify(scheduleKey(fields.schedule));
    // The editor takes the template over: generation is gated on their permission from now on.
    const patch: Record<string, unknown> = {
      ...fields.row,
      createdBy: this.cls.get<number>('userId') ?? old.createdBy ?? null,
    };

    if (scheduleChanged || old.status === 'completed') {
      const state = initialState(
        fields.schedule,
        this.resumeFrom(old, today),
        Number(old.occurrencesCount),
      );
      Object.assign(patch, {
        nextDate: state.nextDate,
        triggerDate: state.triggerDate,
        // A paused template stays paused; otherwise the schedule decides.
        status: old.status === 'paused' ? 'paused' : state.status,
      });
    }
    try {
      await this.templateModel()
        .query()
        .findById(id)
        .patch(patch as any);
    } catch (e) {
      if (isDuplicateKey(e)) throw recurringError(RecurringError.NAME_EXISTS);
      throw e;
    }
    const fresh = await this.mustFind(id);
    await this.triggerIfDue(
      fresh.scheduleType,
      toDateString(fresh.triggerDate),
      today,
      fresh.status,
    );
    return this.present(fresh, true);
  }

  /** Deletes the template and its run log. Generated transactions are kept. */
  async delete(id: number) {
    await this.mustFind(id);
    await this.runModel().query().where({ templateId: id }).delete();
    await this.templateModel().query().deleteById(id);
    return { id };
  }

  async pause(id: number) {
    const t = await this.mustFind(id);
    if (t.status === 'completed')
      throw recurringError(RecurringError.COMPLETED);
    if (t.status === 'paused') return this.present(t, false);
    await this.templateModel()
      .query()
      .findById(id)
      .patch({ status: 'paused' } as any);
    return this.get(id);
  }

  /**
   * Resumes from the first occurrence on or after today (missed periods are not back-filled). The user
   * who resumes takes the template over: generation is gated on their permission from now on.
   */
  async resume(id: number) {
    const t = await this.mustFind(id);
    if (t.status !== 'paused') throw recurringError(RecurringError.NOT_PAUSED);
    const today = await this.clock.today();
    const state = initialState(
      scheduleOf(t),
      this.resumeFrom(t, today),
      Number(t.occurrencesCount),
    );
    await this.templateModel()
      .query()
      .findById(id)
      .patch({
        status: state.status,
        nextDate: state.nextDate,
        triggerDate: state.triggerDate,
        failureCount: 0,
        lastError: null,
        createdBy: this.cls.get<number>('userId') ?? t.createdBy ?? null,
      } as any);
    await this.triggerIfDue(t.scheduleType, state.triggerDate, today);
    return this.get(id);
  }

  // ---- helpers ----

  async mustFind(id: number): Promise<ObRecurringTemplate> {
    const t = await this.templateModel().query().findById(id);
    if (!t) throw recurringError(RecurringError.NOT_FOUND);
    return t;
  }

  private baseQuery() {
    return this.templateModel()
      .query()
      .select(
        'ob_recurring_templates.*',
        'contacts.display_name as contact_name',
      )
      .leftJoin('contacts', 'contacts.id', 'ob_recurring_templates.contact_id');
  }

  /** Never schedule an occurrence on or before the last one generated. */
  private resumeFrom(t: ObRecurringTemplate, today: string): string {
    const previous = toDateString(t.previousDate);
    const afterPrevious = previous ? shiftDays(previous, 1) : today;
    return afterPrevious > today ? afterPrevious : today;
  }

  private async triggerIfDue(
    scheduleType: ScheduleType,
    trigger: string | null,
    today: string,
    status = 'active',
  ) {
    if (
      scheduleType === 'scheduled' &&
      status === 'active' &&
      trigger &&
      trigger <= today
    ) {
      await this.queue.enqueueCurrentTenant();
    }
  }

  /** Validates the request and returns the columns to store. */
  private async prepare(
    dto: RecurringTemplateDto,
    today: string,
    selfId?: number,
  ) {
    const name = (dto.name ?? '').trim();
    if (!name) throw recurringError(RecurringError.NAME_REQUIRED);
    const txnType = dto.txnType as RecurringTxnType;
    txnSpec(txnType);

    const schedule: Schedule = {
      scheduleType: dto.scheduleType as ScheduleType,
      frequency: (dto.frequency as Frequency) ?? null,
      repeatInterval: dto.repeatInterval ?? null,
      startDate: toDateString(dto.startDate),
      endDate: toDateString(dto.endDate),
      maxOccurrences: dto.maxOccurrences ?? null,
      daysInAdvance: dto.daysInAdvance ?? 0,
      remindDaysBefore: dto.remindDaysBefore ?? 0,
    };
    validateSchedule(schedule);
    if (schedule.scheduleType === 'unscheduled') {
      Object.assign(schedule, {
        frequency: null,
        repeatInterval: null,
        startDate: null,
        endDate: null,
        maxOccurrences: null,
        daysInAdvance: 0,
        remindDaysBefore: 0,
      });
    }

    const payload = normaliseTemplatePayload(
      txnType,
      dto.payload ?? {},
      schedule.startDate ?? today,
    );
    if (txnType === 'journal_entry') assertJournalBalanced(payload);
    // Validate as the first occurrence would be sent, so a bad template fails now, not at 2 a.m.
    await validatePayload(
      TXN_ENGINE[txnType].dto,
      buildOccurrencePayload(
        txnType,
        payload,
        schedule.startDate ?? today,
        generatedNumber(selfId ?? 0, schedule.startDate ?? today),
      ),
    );

    return {
      schedule,
      row: {
        name,
        txnType,
        scheduleType: schedule.scheduleType,
        frequency: schedule.frequency,
        repeatInterval: schedule.repeatInterval,
        startDate: schedule.startDate,
        endDate: schedule.endDate,
        maxOccurrences: schedule.maxOccurrences,
        daysInAdvance: schedule.daysInAdvance,
        remindDaysBefore: schedule.remindDaysBefore,
        contactId: payloadContactId(txnType, payload),
        amount: fromMilli(payloadTotalMilli(txnType, payload)),
        payload: JSON.stringify(payload),
      },
    };
  }

  private present(
    t: ObRecurringTemplate & { contactName?: string },
    withPayload: boolean,
  ) {
    const schedule = scheduleOf(t);
    return {
      id: t.id,
      name: t.name,
      txnType: t.txnType,
      txnTypeLabel: txnSpec(t.txnType).label,
      scheduleType: t.scheduleType,
      frequency: t.frequency ?? null,
      repeatInterval: t.repeatInterval ?? null,
      intervalLabel: intervalLabel(schedule),
      startDate: toDateString(t.startDate),
      endDate: toDateString(t.endDate),
      maxOccurrences: t.maxOccurrences ?? null,
      daysInAdvance: Number(t.daysInAdvance) || 0,
      remindDaysBefore: Number(t.remindDaysBefore) || 0,
      status: t.status,
      nextDate: toDateString(t.nextDate),
      triggerDate: toDateString(t.triggerDate),
      previousDate: toDateString(t.previousDate),
      occurrencesCount: Number(t.occurrencesCount) || 0,
      failureCount: Number(t.failureCount) || 0,
      lastError: t.lastError ?? null,
      contactId: t.contactId ?? null,
      contactName: t.contactName ?? null,
      amount: fromMilli(toMilli(t.amount)),
      ...(withPayload ? { payload: JSON.parse(t.payload || '{}') } : {}),
    };
  }
}

const scheduleKey = (s: Schedule) => [
  s.scheduleType,
  s.frequency ?? null,
  s.repeatInterval ?? null,
  s.startDate ?? null,
  s.endDate ?? null,
  s.maxOccurrences ?? null,
  Number(s.daysInAdvance) || 0,
  Number(s.remindDaysBefore) || 0,
];
