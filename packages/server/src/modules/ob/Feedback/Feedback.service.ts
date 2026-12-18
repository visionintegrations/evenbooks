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
import {
  buildIssue,
  cleanMessage,
  cleanVersion,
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
const SWEEP_BATCH = 50;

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
      message,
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
   * and a row with an issue number is never sent again. A retryable failure is
   * rethrown so the queue retries; `final` marks the last attempt as failed.
   */
  async send(feedbackId: number, final = false): Promise<void> {
    const now = new Date();
    const claimed = await this.feedbackModel
      .query()
      .where('id', feedbackId)
      .whereNull('issueNumber')
      .where((q) =>
        q
          .whereIn('status', ['pending', 'failed'])
          .orWhere((s) =>
            s
              .where('status', 'sending')
              .where(
                'updatedAt',
                '<',
                new Date(now.getTime() - STALE_SENDING_MS),
              ),
          ),
      )
      .patch({ status: 'sending', updatedAt: now } as any)
      .increment('attempts', 1);
    if (!claimed) return;
    const row = await this.feedbackModel.query().findById(feedbackId);
    if (!row) return;

    try {
      const issue = await this.client.createIssue(
        buildIssue({
          kind: row.kind,
          message: row.message,
          page: row.page,
          appVersion: row.appVersion,
        }),
      );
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
    } catch (error) {
      const code =
        error instanceof GithubIssueError ? error.code : 'unknown_error';
      const retryable = error instanceof GithubIssueError && error.retryable;
      const willRetry = retryable && !final;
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
      if (willRetry) throw new GithubIssueError(code, true);
    }
  }

  /**
   * Queues rows that never went out: pending ones that were not queued, and
   * failed ones, a bounded number of times. Also the hook for a later admin
   * "resend" action (`ids` limits it to chosen rows).
   */
  async resendUnsent(ids?: number[], now = new Date()): Promise<number> {
    if (!this.isEnabled()) return 0;
    const query = this.feedbackModel
      .query()
      .whereNull('issueNumber')
      .limit(SWEEP_BATCH);
    if (ids?.length) {
      query.whereIn('id', ids).whereIn('status', ['pending', 'failed']);
    } else {
      query
        .where('attempts', '<', SWEEP_MAX_ATTEMPTS)
        .where((q) =>
          q
            .where((p) =>
              p
                .where('status', 'pending')
                .where(
                  'updatedAt',
                  '<',
                  new Date(now.getTime() - SWEEP_PENDING_AFTER_MS),
                ),
            )
            .orWhere((f) =>
              f
                .where('status', 'failed')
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
