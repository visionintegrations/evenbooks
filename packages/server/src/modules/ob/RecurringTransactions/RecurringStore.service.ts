import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { ObRecurringRun } from './models/ObRecurringRun.model';
import type { AdvancedSchedule } from './schedule';
import {
  MAX_CONSECUTIVE_FAILURES,
  MAX_TEMPLATES_PER_PASS,
} from './RecurringTransactions.types';

/** Evenbooks B4: the database operations template generation needs (kept small so it can be faked in tests). */
@Injectable()
export class RecurringStore {
  constructor(
    @Inject(ObRecurringTemplate.name)
    private readonly templateModel: TenantModelProxy<
      typeof ObRecurringTemplate
    >,
    @Inject(ObRecurringRun.name)
    private readonly runModel: TenantModelProxy<typeof ObRecurringRun>,
  ) {}

  async findTemplate(id: number): Promise<ObRecurringTemplate | undefined> {
    return await this.templateModel().query().findById(id);
  }

  /** Active Scheduled templates whose trigger date has come. */
  async dueTemplateIds(today: string): Promise<number[]> {
    const rows = await this.templateModel()
      .query()
      .select('id')
      .where({ status: 'active', scheduleType: 'scheduled' })
      .whereNotNull('triggerDate')
      .where('triggerDate', '<=', today)
      .orderBy('triggerDate', 'asc')
      .limit(MAX_TEMPLATES_PER_PASS);
    return rows.map((r) => r.id);
  }

  async runExists(templateId: number, occurrenceKey: string): Promise<boolean> {
    const run = await this.runModel()
      .query()
      .findOne({ templateId, occurrenceKey });
    return !!run;
  }

  async scheduledRunCount(templateId: number): Promise<number> {
    const row: any = await this.runModel()
      .query()
      .where({ templateId, kind: 'scheduled' })
      .count('id as count')
      .first();
    return Number(row?.count ?? 0);
  }

  /**
   * Moves the schedule past `occurrenceDate` only if it still points there and the template is active
   * (compare-and-set), so concurrent generators advance it once. Returns whether this call advanced it.
   */
  async advance(
    templateId: number,
    occurrenceDate: string,
    next: AdvancedSchedule,
    occurrencesCount: number,
  ): Promise<boolean> {
    const updated = await this.templateModel()
      .query()
      .where({ id: templateId, nextDate: occurrenceDate, status: 'active' })
      .patch({
        nextDate: next.nextDate,
        triggerDate: next.triggerDate,
        status: next.status,
        previousDate: occurrenceDate,
        occurrencesCount,
        failureCount: 0,
        lastError: null,
      } as any);
    return updated > 0;
  }

  /** Records a failure that will not fix itself (see isTerminalError) and pauses the template now. */
  async pauseWithError(templateId: number, message: string): Promise<void> {
    const t = await this.findTemplate(templateId);
    if (!t) return;
    await this.templateModel()
      .query()
      .findById(templateId)
      .patch({
        failureCount: Number(t.failureCount) + 1,
        lastError: message.slice(0, 2000),
        status: t.status === 'active' ? 'paused' : t.status,
      } as any);
  }

  /** Records a failed generation; pauses the template after repeated failures. */
  async recordFailure(templateId: number, message: string): Promise<void> {
    const t = await this.findTemplate(templateId);
    if (!t) return;
    const failureCount = Number(t.failureCount) + 1;
    await this.templateModel()
      .query()
      .findById(templateId)
      .patch({
        failureCount,
        lastError: message.slice(0, 2000),
        status:
          failureCount >= MAX_CONSECUTIVE_FAILURES && t.status === 'active'
            ? 'paused'
            : t.status,
      } as any);
  }
}
