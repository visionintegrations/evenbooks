import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { ObFeedback } from './models/ObFeedback.model';
import {
  FEEDBACK_LIMITS,
  FEEDBACK_MESSAGES,
  FeedbackKind,
} from './Feedback.constants';
import { randomBytes } from 'crypto';
import { Knex } from 'knex';
import { raw } from 'objection';
import {
  buildIssue,
  cleanMessage,
  cleanVersion,
  decodeStored,
  encodeForStorage,
  readFeedbackConfig,
  scrubPagePath,
} from './Feedback.rules';
import { GithubIssueError, IssueClient } from './GithubIssueClient';
import { FeedbackRateLimiter } from './FeedbackRateLimiter.service';
import { FeedbackQueue } from './FeedbackQueue.service';

export const FEEDBACK_ISSUE_CLIENT = 'OB_FEEDBACK_ISSUE_CLIENT';
export const FEEDBACK_ENV = 'OB_FEEDBACK_ENV';

/** A row left in "sending" this long is taken as a crashed attempt. */
const STALE_SENDING_MS = 10 * 60 * 1000;
const SWEEP_PENDING_AFTER_MS = 5 * 60 * 1000;
const SWEEP_FAILED_AFTER_MS = 60 * 60 * 1000;
const SWEEP_MAX_ATTEMPTS = 15;
/** Set when a person released a row; the sweep then ignores the attempt cap. */
const RESEND_RELEASED = 'resend_released';
const SWEEP_BATCH = 50;

/** Why a row is not sent again by hand. */
export type ResendRefusal =
  | 'not_found'
  | 'already_sent'
  | 'in_progress'
  | 'changed'
  | 'check_required';

/**
 * Whether a person can send the row again: it failed, its outcome is unknown,
 * or it waits without a job and the sweep has given up on it.
 */
export const canResend = (row: ObFeedback, now = new Date()): boolean =>
  !row.issueNumber &&
  (row.status === 'failed' ||
    row.status === 'unknown' ||
    (row.status === 'pending' &&
      row.attempts >= SWEEP_MAX_ATTEMPTS &&
      new Date(row.updatedAt).getTime() < now.getTime() - STALE_SENDING_MS));

@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(
    @Inject(ObFeedback.name) private readonly feedbackModel: typeof ObFeedback,
    @Inject(FEEDBACK_ISSUE_CLIENT) private readonly client: IssueClient,
    @Inject(FEEDBACK_ENV)
    private readonly env: () => Record<string, string | undefined>,
    @Inject(TenantModel.name) private readonly tenantModel: typeof TenantModel,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    private readonly limiter: FeedbackRateLimiter,
    private readonly queue: FeedbackQueue,
  ) {}

  /** Exposes on/off only. */
  isEnabled(): boolean {
    return readFeedbackConfig(this.env()) !== null;
  }

  /** One page of the stored messages, newest first, and how many there are. */
  async findPage(
    page: number,
    pageSize: number,
  ): Promise<{ rows: ObFeedback[]; total: number }> {
    const { results, total } = await this.feedbackModel
      .query()
      .orderBy('id', 'desc')
      .page(page - 1, pageSize);
    return { rows: results, total };
  }

  /**
   * Releases one row for another send, in the caller's transaction; after the
   * commit the caller queues it with `queueResend`. `attempts` is the count
   * the person saw: it goes up with every send, so a repeated request is
   * refused also when the send it started is already over. An `unknown` row
   * needs `checked`: the person found no issue with its reference on GitHub.
   */
  async releaseForResend(
    feedbackId: number,
    seen: { attempts: unknown; checked: unknown },
    trx: Knex.Transaction,
  ): Promise<ResendRefusal | null> {
    const now = new Date();
    // Locked, so a second request or a running job waits for this one.
    const row = await this.feedbackModel
      .query(trx)
      .findById(feedbackId)
      .forUpdate();

    if (!row) return 'not_found';
    if (row.issueNumber) return 'already_sent';
    if (!canResend(row, now)) return 'in_progress';
    if (seen.attempts !== row.attempts) return 'changed';
    if (row.status === 'unknown' && seen.checked !== true) {
      return 'check_required';
    }
    await this.feedbackModel
      .query(trx)
      .findById(feedbackId)
      .patch({
        status: 'pending',
        lastError: RESEND_RELEASED,
        updatedAt: now,
      } as any);
    return null;
  }

  /** False when it could not be queued: the sweep sends the row later. */
  async queueResend(feedbackId: number): Promise<boolean> {
    try {
      await this.queue.enqueue(feedbackId);
      return true;
    } catch {
      this.logger.warn(`Feedback ${feedbackId} released but not queued yet`);
      return false;
    }
  }

  /**
   * The company the user sent from, kept only locally. Only when the user is
   * a member; otherwise null.
   */
  async resolveTenantId(
    userId: number,
    organizationId: unknown,
  ): Promise<number | null> {
    if (typeof organizationId !== 'string' || !organizationId) return null;
    try {
      const tenant = await this.tenantModel.query().findOne({ organizationId });
      if (!tenant) return null;
      const member = await this.userTenantModel
        .query()
        .findOne({ userId, tenantId: tenant.id });
      return member ? Number(tenant.id) : null;
    } catch {
      return null;
    }
  }

  /**
   * Validates, rate limits, stores the row, then queues the send. The row is
   * stored first, so a queue or GitHub failure never loses the message.
   */
  async submit(input: {
    userId: number;
    tenantId: number | null;
    kind: FeedbackKind;
    message: unknown;
    page?: unknown;
    appVersion?: unknown;
  }): Promise<{ received: true }> {
    if (!this.isEnabled()) {
      throw new HttpException(
        FEEDBACK_MESSAGES.unavailable,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const message = cleanMessage(input.message);
    if (message.length < FEEDBACK_LIMITS.messageMin) {
      throw new HttpException(
        FEEDBACK_MESSAGES.tooShort,
        HttpStatus.BAD_REQUEST,
      );
    }
    const verdict = await this.limiter.consume(input.userId);
    if (verdict === 'user_limited') {
      throw new HttpException(
        FEEDBACK_MESSAGES.limited,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (verdict === 'global_limited') {
      throw new HttpException(
        FEEDBACK_MESSAGES.busy,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (verdict === 'error') {
      throw new HttpException(
        FEEDBACK_MESSAGES.unavailable,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const now = new Date();
    const row = await this.feedbackModel.query().insertAndFetch({
      tenantId: input.tenantId,
      userId: input.userId,
      kind: input.kind,
      message: encodeForStorage(message),
      reference: randomBytes(8).toString('hex'),
      page: scrubPagePath(input.page),
      appVersion: cleanVersion(input.appVersion),
      status: 'pending',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    } as any);
    try {
      await this.queue.enqueue(row.id);
    } catch {
      // The row is safe; the sweep sends it later.
      this.logger.warn(`Feedback ${row.id} stored but not queued yet`);
    }
    return { received: true };
  }

  /**
   * Sends one stored row. Safe to call twice: only one caller claims the row,
   * and a row with an issue number is never sent again.
   *
   * Duplicate protection: once the request may have reached GitHub (a timeout,
   * an unreadable 201, a failure saving the issue number, a crash) the row goes
   * to the terminal `unknown` state instead of being retried. The sweep skips
   * it; a person resends it by id after looking for the reference in the
   * issue body. A retryable failure that proves nothing was created (refused
   * connection, DNS, 5xx, 429, 403) is rethrown so the queue retries; `final`
   * marks the last attempt as failed.
   */
  async send(feedbackId: number, final = false): Promise<void> {
    const now = new Date();
    const claimed = await this.feedbackModel
      .query()
      .where('id', feedbackId)
      .whereNull('issueNumber')
      .whereIn('status', ['pending', 'failed'])
      .patch({
        status: 'sending',
        updatedAt: now,
        attempts: raw('attempts + 1'),
      } as any);
    if (!claimed) return;
    const row = await this.feedbackModel.query().findById(feedbackId);
    if (!row) return;
    // From here the request may reach GitHub.
    const posting = await this.feedbackModel
      .query()
      .where('id', feedbackId)
      .where('status', 'sending')
      .patch({ status: 'posting', updatedAt: new Date() } as any);
    if (!posting) return;

    let issue: { number: number };
    try {
      issue = await this.client.createIssue(
        buildIssue({
          reference: row.reference,
          kind: row.kind,
          message: decodeStored(row.message),
          page: row.page,
          appVersion: row.appVersion,
        }),
      );
    } catch (error) {
      const known = error instanceof GithubIssueError ? error : null;
      const code = known?.code ?? 'unknown_error';
      if (known?.maybeAccepted) {
        await this.markUnknown(feedbackId, code);
        this.logger.warn(`Feedback ${feedbackId} outcome unknown (${code})`);
        return;
      }
      const willRetry = !!known?.retryable && !final;
      await this.feedbackModel
        .query()
        .findById(feedbackId)
        .patch({
          status: willRetry ? 'pending' : 'failed',
          lastError: code.slice(0, 60),
          updatedAt: new Date(),
        } as any);
      // Log the code only: never the error object, request or response.
      this.logger.warn(`Feedback ${feedbackId} not sent (${code})`);
      if (willRetry) {
        throw new GithubIssueError(code, true, false, known?.retryAfterMs);
      }
      return;
    }

    // Outside the GitHub try: the issue exists now, so a failure to record it
    // must never lead to a second issue.
    try {
      await this.feedbackModel
        .query()
        .findById(feedbackId)
        .patch({
          status: 'sent',
          issueNumber: issue.number,
          lastError: null,
          sentAt: new Date(),
          updatedAt: new Date(),
        } as any);
    } catch {
      this.logger.warn(`Feedback ${feedbackId} sent but not recorded`);
      try {
        await this.feedbackModel
          .query()
          .findById(feedbackId)
          .patch({
            status: 'unknown',
            issueNumber: issue.number,
            lastError: 'save_failed',
            updatedAt: new Date(),
          } as any);
      } catch {
        // Left in "posting": the sweep moves it to "unknown", never resends.
      }
    }
  }

  private async markUnknown(feedbackId: number, code: string): Promise<void> {
    await this.feedbackModel
      .query()
      .findById(feedbackId)
      .patch({
        status: 'unknown',
        lastError: code.slice(0, 60),
        updatedAt: new Date(),
      } as any);
  }

  /**
   * Queues rows that never went out: pending ones that were not queued, and
   * failed ones, a bounded number of times, oldest first. First it reclaims
   * rows a crashed worker left behind: a stale `sending` row was never posted
   * and goes back to `pending`; a stale `posting` row may have created an
   * issue and goes to `unknown`.
   *
   * `ids` is the manual "resend" action: it also takes `unknown` rows (the
   * caller has checked GitHub for the reference) and ignores the attempt cap.
   */
  async resendUnsent(ids?: number[], now = new Date()): Promise<number> {
    if (!this.isEnabled()) return 0;
    const stale = new Date(now.getTime() - STALE_SENDING_MS);
    const scoped = (q: any) => (ids?.length ? q.whereIn('id', ids) : q);
    await scoped(
      this.feedbackModel
        .query()
        .whereNull('issueNumber')
        .where('status', 'sending')
        .where('updatedAt', '<', stale),
    ).patch({ status: 'pending' } as any);
    await scoped(
      this.feedbackModel
        .query()
        .whereNull('issueNumber')
        .where('status', 'posting')
        .where('updatedAt', '<', stale),
    ).patch({ status: 'unknown', lastError: 'stale_posting' } as any);

    const query = this.feedbackModel
      .query()
      .whereNull('issueNumber')
      .orderBy('updatedAt', 'asc')
      .limit(SWEEP_BATCH);
    if (ids?.length) {
      await this.feedbackModel
        .query()
        .whereIn('id', ids)
        .whereNull('issueNumber')
        .where('status', 'unknown')
        .patch({ status: 'pending', updatedAt: now } as any);
      query.whereIn('id', ids).whereIn('status', ['pending', 'failed']);
    } else {
      query.where((q) =>
        q
          .where((p) =>
            p
              .where('status', 'pending')
              .where('attempts', '<', SWEEP_MAX_ATTEMPTS)
              .where(
                'updatedAt',
                '<',
                new Date(now.getTime() - SWEEP_PENDING_AFTER_MS),
              ),
          )
          // Released by a person: sent even after the automatic tries ended.
          .orWhere((r) =>
            r
              .where('status', 'pending')
              .where('lastError', RESEND_RELEASED)
              .where(
                'updatedAt',
                '<',
                new Date(now.getTime() - SWEEP_PENDING_AFTER_MS),
              ),
          )
          .orWhere((f) =>
            f
              .where('status', 'failed')
              .where('attempts', '<', SWEEP_MAX_ATTEMPTS)
              .where(
                'updatedAt',
                '<',
                new Date(now.getTime() - SWEEP_FAILED_AFTER_MS),
              ),
          ),
      );
    }
    const rows = await query;
    let queued = 0;
    for (const row of rows) {
      try {
        await this.queue.enqueue(row.id);
        queued += 1;
      } catch {
        // Next sweep.
      }
    }
    return queued;
  }
}
