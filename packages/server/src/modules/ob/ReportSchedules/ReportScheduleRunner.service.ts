import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ObSavedReport } from '@/modules/ob/Reports/models/ObSavedReport.model';
import { canViewSavedReport } from '@/modules/ob/Reports/builder/builderPermissions';
import { ObReportSchedule } from './models/ObReportSchedule.model';
import { ObReportScheduleRun } from './models/ObReportScheduleRun.model';
import {
  AUDIT_ACTIONS,
  AUDIT_SUBJECT,
  isDuplicateKey,
  LIMITS,
  RUN_ERRORS,
  RunKind,
  RunStatus,
  SCHEDULE_REPORTS,
  scheduleError,
  STALE_SENDING_MS,
} from './ReportSchedules.types';
import { ReportScheduleSettingsService } from './ReportScheduleSettings.service';
import { ReportScheduleClock } from './ReportScheduleClock.service';
import { ReportMailer } from './ReportMailer.service';
import { fileStem, ReportRenderer } from './ReportRenderer.service';
import { reportKind, ReportKind } from './reportKinds';
import { resolvePeriod, ResolvedPeriod } from './period';
import { checkRecipients } from './recipients';
import {
  addDays,
  isIsoDate,
  nextRunAfter,
  pastEndDate,
  toIso,
} from './schedule';
import { AppNameService } from '../AppName/AppName.service';
import { emailHtml } from './emailBody';
import {
  AbilityLike,
  firstUnclaimedRunDate,
  recurrenceOf,
} from './ReportSchedules.service';

const MYSQL_FORMAT = 'YYYY-MM-DD HH:mm:ss';
const mysqlNow = () => moment().format(MYSQL_FORMAT);

const emptyResult = (): DeliveryResult => ({
  status: 'failed',
  error: null,
  recipients: [],
  rejected: [],
  period: null,
  bytes: null,
  attachmentNames: [],
});

/** What a delivery has done so far, so an exception part-way still reports the truth (was the mail sent?). */
interface DeliveryProgress {
  result: DeliveryResult;
  sent: boolean;
}

export interface DeliveryResult {
  status: Exclude<RunStatus, 'sending'>;
  error: string | null;
  recipients: string[];
  rejected: { email: string; reason: string }[];
  period: ResolvedPeriod | null;
  bytes: number | null;
  attachmentNames: string[];
}

export interface RunOutcome {
  scheduleId: number;
  runDate: string;
  runId: number | null;
  status: RunStatus | 'duplicate';
  error: string | null;
}

interface DeliverOptions {
  schedule: ObReportSchedule;
  runDate: string;
  /** The actual send date (org timezone): relative periods ("Last month") and the file name resolve on it. */
  sendDate: string;
  runAsUserId: number;
  kind: RunKind;
  /** Who started the send: the signed-in caller for send now, or the scheduler. */
  triggeredBy: number | 'scheduler';
  /** Send now to the caller only: these addresses replace the schedule's To and Cc. */
  overrideTo?: string[];
}

/**
 * Evenbooks M7.4e: runs due schedules. A run row is inserted (status `sending`) before anything is sent:
 * its unique (schedule, run key) is the claim, so a second worker or a repeated run-due for the same date
 * sends nothing (AR7). Recipients are re-checked against the policy at send time (Decision 2); refused
 * addresses are dropped and audit-logged, and with nobody left the run fails. Reports never post: this
 * module writes no ledger rows (AR1).
 */
@Injectable()
export class ReportScheduleRunner {
  private readonly logger = new Logger(ReportScheduleRunner.name);

  constructor(
    @Inject(ObReportSchedule.name)
    private readonly model: TenantModelProxy<typeof ObReportSchedule>,
    @Inject(ObReportScheduleRun.name)
    private readonly runModel: TenantModelProxy<typeof ObReportScheduleRun>,
    @Inject(ObSavedReport.name)
    private readonly savedReportModel: TenantModelProxy<typeof ObSavedReport>,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    private readonly settings: ReportScheduleSettingsService,
    private readonly clock: ReportScheduleClock,
    private readonly mailer: ReportMailer,
    private readonly renderer: ReportRenderer,
    private readonly auditLog: AuditLogService,
    private readonly cls: ClsService,
    @Optional() private readonly appNameService?: AppNameService,
  ) {}

  /** Sends every active schedule due on or before `asOf` (default: today in the org timezone). */
  async runDue(asOf?: string): Promise<RunOutcome[]> {
    if (asOf !== undefined && !isIsoDate(asOf))
      throw scheduleError('AS_OF_INVALID');
    const today = asOf ?? (await this.clock.today());
    const due = await this.model()
      .query()
      .where('status', 'active')
      .whereNotNull('nextRunDate')
      .where('nextRunDate', '<=', today)
      .orderBy('id');
    const outcomes: RunOutcome[] = [];
    for (const schedule of due) {
      try {
        outcomes.push(await this.runScheduled(schedule, today));
      } catch (error) {
        this.logger.error(
          `Report schedule ${schedule.id} failed to run`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return outcomes;
  }

  /** One scheduled send for the schedule's next run date, then the schedule moves on. */
  async runScheduled(
    schedule: ObReportSchedule,
    today: string,
  ): Promise<RunOutcome> {
    const runDate = toIso(schedule.nextRunDate)!;
    const sendDate = runDate > today ? runDate : today;
    const run = await this.claim(
      schedule.id,
      runDate,
      runDate,
      'scheduled',
      null,
    );
    if (!run) {
      // The date was already claimed (another worker, or an earlier interrupted send): never send it again,
      // but move the schedule on so it does not stop on this date.
      await this.releaseStale(schedule.id, runDate);
      await this.skipPast(schedule, runDate, today);
      return {
        scheduleId: schedule.id,
        runDate,
        runId: null,
        status: 'duplicate',
        error: null,
      };
    }
    // deliver() catches its own failures and reports whether the mail went out; this guard is a backstop.
    let result: DeliveryResult;
    try {
      result = await this.deliver({
        schedule,
        runDate,
        sendDate,
        runAsUserId: schedule.runAsUserId,
        kind: 'scheduled',
        triggeredBy: 'scheduler',
      });
    } catch (error) {
      this.logger.error(
        `Report schedule ${schedule.id}: run for ${runDate} was interrupted`,
        error instanceof Error ? error.stack : String(error),
      );
      result = { ...emptyResult(), error: RUN_ERRORS.RUN_INTERRUPTED };
    }
    try {
      await this.finish(run, result);
    } catch (error) {
      // Still advance: a sent email must count towards "end after n" even if its run row could not be saved.
      this.logger.error(
        `Report schedule ${schedule.id}: could not save run ${run.id} (${result.status})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    await this.advance(schedule, runDate, today, result);
    return {
      scheduleId: schedule.id,
      runDate,
      runId: run.id,
      status: result.status,
      error: result.error,
    };
  }

  /**
   * Send now. To the caller only (as the caller, with the caller's permissions) unless `toRecipients`, which
   * needs the owner or an admin and runs as the owner, exactly as the schedule would. The schedule's dates
   * do not move.
   */
  async sendNow(id: number, toRecipients: boolean, ability?: AbilityLike) {
    const schedule = await this.model().query().findById(id);
    if (!schedule) throw scheduleError('SCHEDULE_NOT_FOUND', undefined, 404);
    if (schedule.status === 'ended') throw scheduleError('SCHEDULE_ENDED');
    const callerId = Number(this.cls.get<number>('userId'));
    const isOwnerOrAdmin =
      !!ability?.can('manage', 'all') ||
      Number(schedule.runAsUserId) === callerId;
    if (toRecipients && !isOwnerOrAdmin) {
      throw new ForbiddenException(
        'Only the owner of this schedule or an admin can send it to its recipients.',
      );
    }
    await this.assertCallerCanView(schedule, callerId, ability);
    let overrideTo: string[] | undefined;
    if (!toRecipients) {
      const me = await this.tenantUserModel()
        .query()
        .findOne('systemUserId', callerId);
      if (!me?.email)
        throw new ForbiddenException('Your user has no email address.');
      overrideTo = [me.email];
    }
    const today = await this.clock.today();
    const run = await this.claim(
      schedule.id,
      `manual:${randomUUID()}`,
      today,
      'manual',
      callerId || null,
    );
    let result: DeliveryResult;
    try {
      result = await this.deliver({
        schedule,
        runDate: today,
        sendDate: today,
        runAsUserId: toRecipients ? schedule.runAsUserId : callerId,
        kind: 'manual',
        triggeredBy: callerId,
        overrideTo,
      });
    } catch (error) {
      this.logger.error(
        `Report schedule ${schedule.id}: send now was interrupted`,
        error instanceof Error ? error.stack : String(error),
      );
      result = { ...emptyResult(), error: RUN_ERRORS.RUN_INTERRUPTED };
    }
    let saved: ObReportScheduleRun;
    try {
      saved = await this.finish(run!, result);
    } catch (error) {
      this.logger.error(
        `Report schedule ${schedule.id}: could not save send-now run ${run!.id}`,
        error instanceof Error ? error.stack : String(error),
      );
      if (result.status !== 'sent') {
        await this.runModel()
          .query()
          .patch({ status: 'failed', error: RUN_ERRORS.RUN_INTERRUPTED } as any)
          .where('id', run!.id)
          .where('status', 'sending')
          .catch(() => undefined);
      }
      throw scheduleError('SEND_INTERRUPTED', { runId: run!.id }, 500);
    }
    // The row is marked failed/RUN_INTERRUPTED and audited by deliver(); give the caller a clean error.
    if (result.error === RUN_ERRORS.RUN_INTERRUPTED) {
      throw scheduleError('SEND_INTERRUPTED', { runId: run!.id }, 500);
    }
    return saved;
  }

  /** The attachment exactly as a run on `asOf` would build it, for the caller (who must be able to run it). */
  async preview(
    id: number,
    format: 'pdf' | 'xlsx',
    asOf: string | undefined,
    ability?: AbilityLike,
  ) {
    const schedule = await this.model().query().findById(id);
    if (!schedule) throw scheduleError('SCHEDULE_NOT_FOUND', undefined, 404);
    if (asOf !== undefined && !isIsoDate(asOf))
      throw scheduleError('AS_OF_INVALID');
    const report = await this.assertCallerCanView(
      schedule,
      Number(this.cls.get<number>('userId')),
      ability,
    );
    const kind = report ? reportKind(report.reportType) : undefined;
    if (!report || !kind) throw scheduleError('REPORT_TYPE_NOT_SCHEDULABLE');
    if (!ability?.can(kind.ability.action, kind.ability.subject)) {
      throw new ForbiddenException(
        `You do not have permission to ${kind.ability.action} ${kind.ability.subject}`,
      );
    }
    const runDate = asOf ?? (await this.clock.today());
    const period = resolvePeriod(
      report.options ?? {},
      runDate,
      await this.clock.fiscalStartMonth(),
      kind.asOf,
    );
    if (!period) throw scheduleError('REPORT_PERIOD_UNSUPPORTED');
    const stem = fileStem(report.name, runDate);
    const rendered = await this.renderer.render({
      kind,
      options: report.options ?? {},
      period,
      pdf: format === 'pdf',
      xlsx: format === 'xlsx',
      bodyTable: false,
      fileStem: stem,
    });
    return { ...rendered.attachments[0], period };
  }

  /**
   * M7.4d: the caller of preview / send now must be able to see the saved report; another user's private
   * report is a 404, exactly as in the saved reports API. A missing report is left to the existing checks.
   */
  private async assertCallerCanView(
    schedule: ObReportSchedule,
    callerId: number,
    ability?: AbilityLike,
  ) {
    const report = await this.savedReportModel()
      .query()
      .findById(schedule.savedReportId);
    if (report && !canViewSavedReport(report, callerId, ability)) {
      throw scheduleError('SAVED_REPORT_NOT_FOUND', undefined, 404);
    }
    return report;
  }

  /** Inserts the claim row; null when this schedule already has a run with this key. */
  private async claim(
    scheduleId: number,
    runKey: string,
    runDate: string,
    kind: RunKind,
    triggeredBy: number | null,
  ): Promise<ObReportScheduleRun | null> {
    try {
      return await this.runModel()
        .query()
        .insertAndFetch({
          scheduleId,
          runKey,
          runDate,
          kind,
          status: 'sending',
          triggeredBy,
          createdAt: mysqlNow(),
        } as any);
    } catch (err) {
      if (isDuplicateKey(err)) return null;
      throw err;
    }
  }

  /**
   * A claim row left `sending` by a worker that stopped is marked failed; its date stays claimed. The age
   * check runs in the database against a cutoff built exactly as created_at was written (mysqlNow, process
   * local time, no driver Date round-trip), so the driver's or DB session's timezone cannot skew it.
   */
  private async releaseStale(scheduleId: number, runKey: string) {
    const cutoff = moment()
      .subtract(STALE_SENDING_MS, 'milliseconds')
      .format(MYSQL_FORMAT);
    await this.runModel()
      .query()
      .patch({ status: 'failed', error: RUN_ERRORS.RUN_INTERRUPTED } as any)
      .where('scheduleId', scheduleId)
      .where('runKey', runKey)
      .where('status', 'sending')
      .where('createdAt', '<', cutoff);
  }

  /** Moves the schedule to its first unclaimed date after `runDate` (and not before today). */
  private async skipPast(
    schedule: ObReportSchedule,
    runDate: string,
    today: string,
  ) {
    const after = addDays(runDate, 1);
    const next = await firstUnclaimedRunDate(
      this.runModel,
      schedule.id,
      recurrenceOf(schedule),
      after > today ? after : today,
    );
    // Conditional: `schedule` may be a stale snapshot. Only move it if it is still active on the date we saw,
    // so a schedule ended, paused or already moved on by someone else is left as it is.
    await this.model()
      .query()
      .patch({
        nextRunDate: next,
        ...(next === null ? { status: 'ended' } : {}),
      } as any)
      .where('id', schedule.id)
      .where('status', 'active')
      .where('nextRunDate', runDate);
  }

  private finish(run: ObReportScheduleRun, r: DeliveryResult) {
    return this.runModel()
      .query()
      .patchAndFetchById(run.id, {
        status: r.status,
        error: r.error,
        recipients: r.recipients,
        rejectedRecipients: r.rejected,
        periodFrom: r.period?.fromDate ?? null,
        periodTo: r.period?.toDate ?? null,
        attachmentBytes: r.bytes,
        sentAt: r.status === 'sent' ? mysqlNow() : null,
      } as any);
  }

  /**
   * Moves the schedule past the run. Missed dates are not replayed: after downtime one email goes out and
   * the next date is after today. "After n times" counts sent emails only. A schedule whose report is gone
   * ends; one whose owner can no longer run (or see) it pauses until an authorised user edits and saves it
   * (taking it over). Conditional like skipPast(): a schedule paused, ended or edited while it was sending is
   * not moved (or revived); only its last-run fields are recorded.
   */
  private async advance(
    schedule: ObReportSchedule,
    runDate: string,
    today: string,
    r: DeliveryResult,
  ) {
    const rec = recurrenceOf(schedule);
    let remaining = schedule.remainingRuns ?? null;
    if (r.status === 'sent' && remaining !== null)
      remaining = Math.max(0, remaining - 1);
    const next = nextRunAfter(rec, runDate > today ? runDate : today);
    let status = schedule.status;
    if (remaining === 0 || pastEndDate(rec, next)) status = 'ended';
    if (
      r.error === RUN_ERRORS.REPORT_NOT_FOUND ||
      r.error === RUN_ERRORS.REPORT_TYPE_NOT_SCHEDULABLE
    ) {
      status = 'ended';
    } else if (
      r.error === RUN_ERRORS.OWNER_NOT_ACTIVE ||
      r.error === RUN_ERRORS.OWNER_NOT_AUTHORISED ||
      r.error === RUN_ERRORS.REPORT_NOT_VISIBLE
    ) {
      status = 'paused';
    }
    const lastRun = {
      lastRunAt: mysqlNow(),
      lastStatus: r.status,
      lastError: r.error,
    };
    const moved = await this.model()
      .query()
      .patch({
        nextRunDate: status === 'ended' ? null : next,
        remainingRuns: remaining,
        status,
        ...lastRun,
      } as any)
      .where('id', schedule.id)
      .where('status', 'active')
      .where('nextRunDate', runDate);
    if (moved) return;
    await this.model()
      .query()
      .patch(lastRun as any)
      .where('id', schedule.id);
    // A sent email still counts towards "end after n", unless an edit reset the counter meanwhile. Known
    // limit: an edit that resets the counter to the very value we read is indistinguishable here (it would
    // need a schedule version column), so that rare case loses one run from the new count.
    if (
      r.status === 'sent' &&
      remaining !== null &&
      remaining !== schedule.remainingRuns
    ) {
      await this.model()
        .query()
        .patch({
          remainingRuns: remaining,
          ...(remaining === 0 ? { status: 'ended', nextRunDate: null } : {}),
        } as any)
        .where('id', schedule.id)
        .where('remainingRuns', schedule.remainingRuns);
    }
  }

  /**
   * Runs the whole delivery with `userId` set to the user the report runs as (audit rows name them). Never
   * throws: an exception before the mail went out is a failed RUN_INTERRUPTED run; one after it is still a
   * sent run with its recipients. Either way exactly one SENT / SKIPPED / SEND_FAILED audit row is written,
   * and a failing audit write is logged without changing the result.
   */
  private async deliver(opts: DeliverOptions): Promise<DeliveryResult> {
    const previous = this.cls.get<number>('userId');
    this.cls.set('userId', opts.runAsUserId);
    const progress: DeliveryProgress = { result: emptyResult(), sent: false };
    try {
      let result: DeliveryResult;
      try {
        result = await this.deliverAs(opts, progress);
      } catch (error) {
        this.logger.error(
          `Report schedule ${opts.schedule.id}: delivery for ${opts.runDate} was interrupted ${
            progress.sent ? 'after' : 'before'
          } the email was sent`,
          error instanceof Error ? error.stack : String(error),
        );
        result = progress.sent
          ? { ...progress.result, status: 'sent', error: null }
          : {
              ...progress.result,
              status: 'failed',
              error: RUN_ERRORS.RUN_INTERRUPTED,
            };
      }
      await this.recordOutcome(opts, result);
      return result;
    } finally {
      this.cls.set('userId', previous);
    }
  }

  private async recordOutcome(opts: DeliverOptions, result: DeliveryResult) {
    try {
      await this.auditLog.record({
        action:
          result.status === 'sent'
            ? AUDIT_ACTIONS.SENT
            : result.status === 'skipped'
              ? AUDIT_ACTIONS.SKIPPED
              : AUDIT_ACTIONS.SEND_FAILED,
        subject: AUDIT_SUBJECT,
        subjectId: opts.schedule.id,
        metadata: {
          runDate: opts.runDate,
          sendDate: opts.sendDate,
          kind: opts.kind,
          triggeredBy: opts.triggeredBy,
          toCallerOnly: !!opts.overrideTo,
          recipients: result.recipients,
          rejected: result.rejected,
          error: result.error,
          period: result.period,
          attachments: result.attachmentNames,
          bytes: result.bytes,
        },
      });
    } catch (error) {
      this.logger.error(
        `Report schedule ${opts.schedule.id}: audit row for ${opts.runDate} (${result.status}) could not be written`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async deliverAs(
    opts: DeliverOptions,
    progress: DeliveryProgress,
  ): Promise<DeliveryResult> {
    const { schedule, runDate } = opts;
    // Filled in as the delivery goes, so deliver() can report what happened if something throws.
    const result = progress.result;
    const skip = (error: string) => ({
      ...result,
      status: 'skipped' as const,
      error,
    });
    const fail = (error: string) => ({
      ...result,
      status: 'failed' as const,
      error,
    });

    const report = await this.savedReportModel()
      .query()
      .findById(schedule.savedReportId);
    if (!report) return skip(RUN_ERRORS.REPORT_NOT_FOUND);
    const kind = reportKind(report.reportType);
    if (!kind) return skip(RUN_ERRORS.REPORT_TYPE_NOT_SCHEDULABLE);

    const denied = await this.runAsDenied(
      opts.runAsUserId,
      kind,
      !opts.overrideTo,
      report,
    );
    if (denied) return skip(denied);

    // Send-time recipient check (Decision 2): members may have left, the allow-list may have shrunk.
    const policy = await this.settings.policy();
    const to = checkRecipients(
      opts.overrideTo ?? schedule.toRecipients ?? [],
      policy,
    );
    const cc = opts.overrideTo
      ? { allowed: [], rejected: [] }
      : checkRecipients(schedule.ccRecipients ?? [], policy);
    result.rejected = [...to.rejected, ...cc.rejected];
    let toList = to.allowed;
    let ccList = cc.allowed.filter((e) => !toList.includes(e));
    if (!toList.length && ccList.length) {
      toList = ccList;
      ccList = [];
    }
    result.recipients = [...toList, ...ccList];
    if (result.rejected.length) {
      await this.auditLog.record({
        action: AUDIT_ACTIONS.RECIPIENTS_REJECTED,
        subject: AUDIT_SUBJECT,
        subjectId: schedule.id,
        metadata: { runDate, rejected: result.rejected },
      });
    }
    if (!toList.length) return fail(RUN_ERRORS.RECIPIENTS_NOT_ALLOWED);
    if (!this.mailer.isConfigured())
      return fail(RUN_ERRORS.MAIL_NOT_CONFIGURED);

    const period = resolvePeriod(
      report.options ?? {},
      opts.sendDate,
      await this.clock.fiscalStartMonth(),
      kind.asOf,
    );
    if (!period) return fail(RUN_ERRORS.REPORT_FAILED);
    result.period = period;

    let rendered;
    try {
      rendered = await this.renderer.render({
        kind,
        options: report.options ?? {},
        period,
        pdf: !!schedule.attachPdf,
        xlsx: !!schedule.attachXlsx,
        bodyTable: !!schedule.bodyTable,
        fileStem: fileStem(report.name, opts.sendDate),
      });
    } catch (error) {
      this.logger.error(
        `Report schedule ${schedule.id}: rendering failed`,
        error instanceof Error ? error.stack : String(error),
      );
      return fail(RUN_ERRORS.REPORT_FAILED);
    }
    result.bytes = rendered.bytes;
    result.attachmentNames = rendered.attachments.map((a) => a.filename);
    if (rendered.bytes > LIMITS.ATTACHMENT_BYTES)
      return fail(RUN_ERRORS.ATTACHMENT_TOO_LARGE);

    const periodLabel =
      period.fromDate === period.toDate
        ? `As of ${period.toDate}`
        : `${period.fromDate} to ${period.toDate}`;
    try {
      await this.mailer.send({
        to: toList,
        cc: ccList,
        subject: schedule.subject,
        html: emailHtml({
          reportName: report.name,
          periodLabel,
          note: schedule.note,
          attachmentNames: result.attachmentNames,
          tableHtml: rendered.tableHtml,
          appName: await this.appNameService?.get(),
        }),
        attachments: rendered.attachments,
      });
      progress.sent = true;
    } catch (error) {
      this.logger.error(
        `Report schedule ${schedule.id}: mail send failed`,
        error instanceof Error ? error.message : String(error),
      );
      return fail(RUN_ERRORS.MAIL_SEND_FAILED);
    }
    return { ...result, status: 'sent', error: null };
  }

  /**
   * Null when the user is an active member who may see (M7.4d) and run the report (and, for scheduled sends,
   * schedule it).
   */
  private async runAsDenied(
    systemUserId: number,
    kind: ReportKind,
    needsScheduleAbility: boolean,
    report: ObSavedReport,
  ): Promise<string | null> {
    const user = await this.tenantUserModel()
      .query()
      .findOne('systemUserId', systemUserId)
      .withGraphFetched('role.permissions');
    if (!user || !user.active || !user.inviteAcceptedAt || !user.role) {
      return RUN_ERRORS.OWNER_NOT_ACTIVE;
    }
    const ability = getAbilityForRole(user.role);
    if (!ability.can(kind.ability.action, kind.ability.subject)) {
      return RUN_ERRORS.OWNER_NOT_AUTHORISED;
    }
    if (
      needsScheduleAbility &&
      !ability.can(SCHEDULE_REPORTS, AbilitySubject.Report)
    ) {
      return RUN_ERRORS.OWNER_NOT_AUTHORISED;
    }
    if (!canViewSavedReport(report, systemUserId, ability)) {
      return RUN_ERRORS.REPORT_NOT_VISIBLE;
    }
    return null;
  }
}
