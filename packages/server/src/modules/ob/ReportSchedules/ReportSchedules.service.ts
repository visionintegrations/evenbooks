import {
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ObSavedReport } from '@/modules/ob/Reports/models/ObSavedReport.model';
import { isAdmin } from '@/modules/ob/Reports/reportPermissions';
import { canViewSavedReport } from '@/modules/ob/Reports/builder/builderPermissions';
import { ObReportSchedule } from './models/ObReportSchedule.model';
import { ObReportScheduleRun } from './models/ObReportScheduleRun.model';
import {
  AUDIT_ACTIONS,
  AUDIT_SUBJECT,
  LIMITS,
  scheduleError,
} from './ReportSchedules.types';
import { ReportScheduleSettingsService } from './ReportScheduleSettings.service';
import { ReportScheduleClock } from './ReportScheduleClock.service';
import { reportKind } from './reportKinds';
import { periodSupported } from './period';
import {
  addDays,
  firstRunOnOrAfter,
  pastEndDate,
  Recurrence,
  repeatLabel,
  toIso,
} from './schedule';
import {
  NormalizedSchedule,
  normalizeSchedule,
  rowToInput,
  ScheduleInput,
} from './scheduleInput';

export type AbilityLike = {
  can: (action: string, subject: string) => boolean;
};

export const recurrenceOf = (row: ObReportSchedule): Recurrence => ({
  repeat: row.repeatType,
  everyN: row.everyN,
  weekday: row.weekday ?? null,
  dayOfMonth: row.dayOfMonth ?? null,
  secondDay: row.secondDay ?? null,
  startDate: toIso(row.startDate)!,
  endType: row.endType,
  endDate: toIso(row.endDate),
  endAfter: row.endAfter ?? null,
});

type RunModel = TenantModelProxy<typeof ObReportScheduleRun>;

/**
 * The first run date on or after `from` that has no scheduled run row yet (a date is sent at most once,
 * even after a pause and resume, an edit, or an interrupted send), or null when the schedule has no dates left.
 */
export async function firstUnclaimedRunDate(
  runModel: RunModel,
  scheduleId: number,
  rec: Recurrence,
  from: string,
): Promise<string | null> {
  let cursor = from;
  for (let i = 0; i < 400; i++) {
    const date = firstRunOnOrAfter(rec, cursor);
    if (pastEndDate(rec, date)) return null;
    const claimed = await runModel()
      .query()
      .findOne({ scheduleId, runKey: date });
    if (!claimed) return date;
    cursor = addDays(date, 1);
  }
  return null;
}

/** Evenbooks M7.4e: report schedule CRUD. Every create, edit, pause, resume and end is audit-logged. */
@Injectable()
export class ReportSchedulesService {
  constructor(
    @Inject(ObReportSchedule.name)
    private readonly model: TenantModelProxy<typeof ObReportSchedule>,
    @Inject(ObReportScheduleRun.name)
    private readonly runModel: TenantModelProxy<typeof ObReportScheduleRun>,
    @Inject(ObSavedReport.name)
    private readonly savedReportModel: TenantModelProxy<typeof ObSavedReport>,
    private readonly settings: ReportScheduleSettingsService,
    private readonly clock: ReportScheduleClock,
    private readonly auditLog: AuditLogService,
    private readonly cls: ClsService,
  ) {}

  /** A private report of another user is never named to the caller (M7.4d). */
  public async list(includeEnded = false, ability?: AbilityLike) {
    const query = this.model().query().orderBy('id');
    if (!includeEnded) query.whereNot('status', 'ended');
    const rows = await query;
    const reports = await this.savedReportModel()
      .query()
      .whereIn(
        'id',
        rows.map((r) => r.savedReportId),
      );
    const byId = new Map(reports.map((r) => [r.id, r]));
    return rows.map((r) =>
      this.presentFor(r, byId.get(r.savedReportId), ability),
    );
  }

  public async get(id: number, ability?: AbilityLike) {
    const row = await this.mustFind(id);
    const report = await this.savedReportModel()
      .query()
      .findById(row.savedReportId);
    return this.presentFor(row, report, ability);
  }

  private reportOf(row: ObReportSchedule) {
    return this.savedReportModel().query().findById(row.savedReportId);
  }

  /**
   * M7.4d: a schedule on a report the caller can't see (another user's private report) names nothing of it:
   * no report name or type, and no subject or note (the subject defaults to the report name).
   */
  private presentFor(
    row: ObReportSchedule,
    report: ObSavedReport | undefined,
    ability?: AbilityLike,
  ) {
    if (
      !report ||
      canViewSavedReport(report, this.cls.get<number>('userId'), ability)
    ) {
      return this.present(row, report);
    }
    return {
      ...this.present(row),
      reportPrivate: true,
      subject: null,
      note: null,
    };
  }

  public async mustFind(id: number) {
    const row = await this.model().query().findById(id);
    if (!row) {
      throw scheduleError(
        'SCHEDULE_NOT_FOUND',
        undefined,
        HttpStatus.NOT_FOUND,
      );
    }
    return row;
  }

  public async runs(id: number) {
    await this.mustFind(id);
    return this.runModel()
      .query()
      .where('scheduleId', id)
      .orderBy('id', 'desc')
      .limit(100);
  }

  public async create(input: ScheduleInput, ability?: AbilityLike) {
    const active = await this.model()
      .query()
      .whereNot('status', 'ended')
      .resultSize();
    if (active >= LIMITS.SCHEDULES_PER_ORG) {
      throw scheduleError('SCHEDULE_LIMIT_REACHED', {
        max: LIMITS.SCHEDULES_PER_ORG,
      });
    }
    const today = await this.clock.today();
    const { normalized, report } = await this.validate(input, today, ability);
    const userId = this.userId();
    const next = this.nextFrom(normalized.recurrence, today);
    const row = await this.model()
      .query()
      .insertAndFetch({
        ...this.columns(normalized),
        nextRunDate: next,
        remainingRuns:
          normalized.recurrence.endType === 'after_n'
            ? normalized.recurrence.endAfter
            : null,
        runAsUserId: userId,
        status: 'active',
      } as any);
    await this.auditLog.record({
      action: AUDIT_ACTIONS.CREATED,
      subject: AUDIT_SUBJECT,
      subjectId: row.id,
      metadata: this.auditSnapshot(row, report),
    });
    return this.present(row, report);
  }

  /** Owner or admin. The editor becomes the owner (the report then runs with the editor's permissions). */
  public async edit(id: number, patch: ScheduleInput, ability?: AbilityLike) {
    const existing = await this.assertCanModify(id, ability);
    if (existing.status === 'ended') throw scheduleError('SCHEDULE_ENDED');
    const today = await this.clock.today();
    const merged: ScheduleInput = {
      ...rowToInput(existing),
      ...stripUndefined(patch),
    };
    const { normalized, report } = await this.validate(merged, today, ability);
    const recurrenceChanged =
      JSON.stringify(recurrenceOf(existing)) !==
      JSON.stringify(normalized.recurrence);
    const next = recurrenceChanged
      ? await firstUnclaimedRunDate(
          this.runModel,
          id,
          normalized.recurrence,
          today,
        )
      : toIso(existing.nextRunDate);
    if (recurrenceChanged && next === null) {
      throw scheduleError('END_INVALID', { reason: 'no_dates_left' });
    }
    const row = await this.model()
      .query()
      .patchAndFetchById(id, {
        ...this.columns(normalized),
        nextRunDate: next,
        remainingRuns: recurrenceChanged
          ? normalized.recurrence.endType === 'after_n'
            ? normalized.recurrence.endAfter
            : null
          : existing.remainingRuns,
        runAsUserId: this.userId(),
      } as any);
    await this.auditLog.record({
      action: AUDIT_ACTIONS.EDITED,
      subject: AUDIT_SUBJECT,
      subjectId: id,
      metadata: {
        before: this.auditSnapshot(existing),
        after: this.auditSnapshot(row, report),
      },
    });
    return this.present(row, report);
  }

  public async pause(id: number, ability?: AbilityLike) {
    const row = await this.assertCanModify(id, ability);
    if (row.status === 'ended') throw scheduleError('SCHEDULE_ENDED');
    const updated = await this.model()
      .query()
      .patchAndFetchById(id, { status: 'paused' } as any);
    await this.auditLog.record({
      action: AUDIT_ACTIONS.PAUSED,
      subject: AUDIT_SUBJECT,
      subjectId: id,
    });
    return this.presentFor(updated, await this.reportOf(updated), ability);
  }

  /**
   * Resuming skips the dates missed while paused: the next date is on or after today, and never a date that
   * was already sent. The owner does not change (only an edit transfers ownership).
   */
  public async resume(id: number, ability?: AbilityLike) {
    const row = await this.assertCanModify(id, ability);
    if (row.status === 'ended') throw scheduleError('SCHEDULE_ENDED');
    const today = await this.clock.today();
    const rec = recurrenceOf(row);
    const next = await firstUnclaimedRunDate(this.runModel, id, rec, today);
    const updated = await this.model()
      .query()
      .patchAndFetchById(id, {
        status: next === null ? 'ended' : 'active',
        nextRunDate: next,
        lastError: null,
      } as any);
    await this.auditLog.record({
      action: AUDIT_ACTIONS.RESUMED,
      subject: AUDIT_SUBJECT,
      subjectId: id,
      metadata: { nextRunDate: next },
    });
    return this.presentFor(updated, await this.reportOf(updated), ability);
  }

  /** Delete = end: the schedule stops for good and its run history is kept. */
  public async end(id: number, ability?: AbilityLike) {
    const row = await this.assertCanModify(id, ability);
    if (row.status !== 'ended') {
      await this.model()
        .query()
        .patchAndFetchById(id, { status: 'ended', nextRunDate: null } as any);
      await this.auditLog.record({
        action: AUDIT_ACTIONS.ENDED,
        subject: AUDIT_SUBJECT,
        subjectId: id,
      });
    }
    return { id };
  }

  public async assertCanModify(id: number, ability?: AbilityLike) {
    const row = await this.mustFind(id);
    const userId = this.cls.get<number>('userId');
    if (!isAdmin(ability) && Number(row.runAsUserId) !== Number(userId)) {
      throw new ForbiddenException(
        'Only the owner of this schedule or an admin can change it.',
      );
    }
    return row;
  }

  /**
   * The caller must be able to see (M7.4d: another user's private report is treated as missing) and run the
   * report; its period must resolve on a run date.
   */
  private async validate(
    input: ScheduleInput,
    today: string,
    ability?: AbilityLike,
  ) {
    const report = input.savedReportId
      ? await this.savedReportModel().query().findById(input.savedReportId)
      : undefined;
    if (
      !report ||
      !canViewSavedReport(report, this.cls.get<number>('userId'), ability)
    ) {
      throw scheduleError('SAVED_REPORT_REQUIRED');
    }
    const kind = reportKind(report.reportType);
    if (!kind) {
      throw scheduleError('REPORT_TYPE_NOT_SCHEDULABLE', {
        reportType: report.reportType,
      });
    }
    if (!ability?.can(kind.ability.action, kind.ability.subject)) {
      throw new ForbiddenException(
        `You do not have permission to ${kind.ability.action} ${kind.ability.subject}`,
      );
    }
    if (!periodSupported(report.options ?? {}, kind.asOf)) {
      throw scheduleError('REPORT_PERIOD_UNSUPPORTED');
    }
    const policy = await this.settings.policy();
    const normalized = normalizeSchedule(input, policy, {
      today,
      reportName: report.name,
    });
    if (this.nextFrom(normalized.recurrence, today) === null) {
      throw scheduleError('END_INVALID', { reason: 'no_dates_left' });
    }
    return { normalized, report };
  }

  /** The first run date on or after today, or null when the end date has passed. */
  private nextFrom(rec: Recurrence, today: string): string | null {
    const next = firstRunOnOrAfter(rec, today);
    return pastEndDate(rec, next) ? null : next;
  }

  private columns(n: NormalizedSchedule) {
    return {
      savedReportId: n.savedReportId,
      repeatType: n.recurrence.repeat,
      everyN: n.recurrence.everyN ?? 1,
      weekday: n.recurrence.weekday ?? null,
      dayOfMonth: n.recurrence.dayOfMonth ?? null,
      secondDay: n.recurrence.secondDay ?? null,
      startDate: n.recurrence.startDate,
      endType: n.recurrence.endType ?? 'none',
      endDate: n.recurrence.endDate ?? null,
      endAfter: n.recurrence.endAfter ?? null,
      toRecipients: n.to,
      ccRecipients: n.cc,
      subject: n.subject,
      note: n.note,
      attachPdf: n.attachPdf,
      attachXlsx: n.attachXlsx,
      bodyTable: n.bodyTable,
    };
  }

  private userId(): number {
    const id = Number(this.cls.get<number>('userId'));
    if (!id) throw new ForbiddenException('No signed-in user.');
    return id;
  }

  private auditSnapshot(row: ObReportSchedule, report?: ObSavedReport) {
    return {
      savedReportId: row.savedReportId,
      reportType: report?.reportType,
      repeat: row.repeatType,
      everyN: row.everyN,
      to: row.toRecipients,
      cc: row.ccRecipients ?? [],
      subject: row.subject,
      formats: {
        pdf: !!row.attachPdf,
        xlsx: !!row.attachXlsx,
        bodyTable: !!row.bodyTable,
      },
      runAsUserId: row.runAsUserId,
    };
  }

  public present(row: ObReportSchedule, report?: ObSavedReport | null) {
    const emailStatus =
      row.status === 'ended'
        ? 'ended'
        : row.status === 'paused'
          ? 'paused'
          : row.lastStatus === 'failed' || row.lastStatus === 'skipped'
            ? 'failed'
            : 'on';
    return {
      id: row.id,
      savedReportId: row.savedReportId,
      reportName: report?.name ?? null,
      reportType: report?.reportType ?? null,
      reportPrivate: false,
      repeat: row.repeatType,
      repeatLabel: repeatLabel({ repeat: row.repeatType, everyN: row.everyN }),
      everyN: row.everyN,
      weekday: row.weekday ?? null,
      dayOfMonth: row.dayOfMonth ?? null,
      secondDay: row.secondDay ?? null,
      startDate: toIso(row.startDate),
      nextRunDate: toIso(row.nextRunDate),
      endType: row.endType,
      endDate: toIso(row.endDate),
      endAfter: row.endAfter ?? null,
      remainingRuns: row.remainingRuns ?? null,
      to: row.toRecipients ?? [],
      cc: row.ccRecipients ?? [],
      subject: row.subject,
      note: row.note ?? null,
      attachPdf: !!row.attachPdf,
      attachXlsx: !!row.attachXlsx,
      bodyTable: !!row.bodyTable,
      runAsUserId: row.runAsUserId,
      status: row.status,
      emailStatus,
      lastRunAt: row.lastRunAt ?? null,
      lastStatus: row.lastStatus ?? null,
      lastError: row.lastError ?? null,
    };
  }
}

const stripUndefined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(o ?? {}).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
