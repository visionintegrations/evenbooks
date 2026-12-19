import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  FeedbackKind,
  FeedbackStatus,
} from '@/modules/ob/Feedback/Feedback.constants';
import { decodeStored } from '@/modules/ob/Feedback/Feedback.rules';
import {
  canResend,
  FeedbackService,
  ResendRefusal,
} from '@/modules/ob/Feedback/Feedback.service';
import { SystemAdminActor } from './SystemAdminAudit.service';
import {
  SystemAdminWriteRefused,
  SystemAdminWriteService,
} from './SystemAdminWrite.service';

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 100_000;

export interface SystemFeedback {
  id: number;
  kind: FeedbackKind;
  /** What the user typed. */
  message: string;
  /** The route of the page it was sent from, without record ids. */
  page: string;
  appVersion: string;
  companyId: number | null;
  userId: number;
  state: FeedbackStatus;
  attempts: number;
  /** A short code of the last failure, such as `github_401`. */
  lastError: string | null;
  issueNumber: number | null;
  /** Printed at the end of the GitHub issue, to look for it there. */
  reference: string | null;
  canResend: boolean;
  createdAt: Date;
  updatedAt: Date;
  sentAt: Date | null;
}

export interface SystemFeedbackPage {
  /** Whether feedback can be sent to GitHub at all. */
  sendingConfigured: boolean;
  feedback: SystemFeedback[];
  page: number;
  pageSize: number;
  total: number;
}

const REFUSALS: Record<ResendRefusal, [string, string, HttpStatus]> = {
  not_found: [
    'FEEDBACK_NOT_FOUND',
    'There is no feedback with this id.',
    HttpStatus.NOT_FOUND,
  ],
  already_sent: [
    'ALREADY_SENT',
    'This feedback already has a GitHub issue.',
    HttpStatus.CONFLICT,
  ],
  in_progress: [
    'IN_PROGRESS',
    'This feedback is already being sent.',
    HttpStatus.CONFLICT,
  ],
  changed: [
    'FEEDBACK_CHANGED',
    'This feedback was sent again since you loaded the list. Load it again.',
    HttpStatus.CONFLICT,
  ],
  check_required: [
    'CHECK_REQUIRED',
    'GitHub may already have this issue. Look for its reference there first.',
    HttpStatus.CONFLICT,
  ],
};

/** The feedback of this installation, from the system DB only. */
@Injectable()
export class SystemFeedbackService {
  constructor(
    private readonly feedback: FeedbackService,
    private readonly writes: SystemAdminWriteService,
  ) {}

  async list(query: Record<string, unknown>): Promise<SystemFeedbackPage> {
    const page = pageNumber(query.page, 1, MAX_PAGE);
    const pageSize = pageNumber(
      query.pageSize ?? query.page_size,
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );
    const { rows, total } = await this.feedback.findPage(page, pageSize);

    return {
      sendingConfigured: this.feedback.isEnabled(),
      feedback: rows.map((row) => ({
        id: Number(row.id),
        kind: row.kind,
        message: decodeStored(row.message),
        page: row.page,
        appVersion: row.appVersion,
        companyId: row.tenantId === null ? null : Number(row.tenantId),
        userId: row.userId,
        state: row.status,
        attempts: row.attempts,
        lastError: row.lastError,
        issueNumber: row.issueNumber,
        reference: row.reference,
        canResend: canResend(row),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        sentAt: row.sentAt,
      })),
      page,
      pageSize,
      total,
    };
  }

  /** `body` is checked here, not by a DTO, so a refusal is recorded. */
  async resend(
    actor: SystemAdminActor,
    feedbackId: string,
    body: unknown,
  ): Promise<{ id: number; state: 'pending'; queued: boolean }> {
    const { attempts, checked } = (body ?? {}) as Record<string, unknown>;
    const id = /^[1-9]\d{0,14}$/.test(feedbackId) ? Number(feedbackId) : null;

    await this.writes.run(
      actor,
      {
        action: 'feedback.resend',
        target: feedbackId,
        reason:
          checked === true
            ? 'Resend: no issue with its reference on GitHub'
            : 'Resend',
      },
      async (trx) => {
        if (!this.feedback.isEnabled()) {
          throw new SystemAdminWriteRefused(
            'FEEDBACK_NOT_CONFIGURED',
            'Sending feedback to GitHub is not set up on this server.',
            HttpStatus.CONFLICT,
          );
        }
        const refusal = id
          ? await this.feedback.releaseForResend(id, { attempts, checked }, trx)
          : 'not_found';
        if (refusal) {
          throw new SystemAdminWriteRefused(...REFUSALS[refusal]);
        }
      },
    );
    // After the commit: a job that runs sooner would not find it released.
    const queued = await this.feedback.queueResend(id!);
    return { id: id!, state: 'pending', queued };
  }
}

/** A whole number from 1 to `max`; `fallback` for anything else. */
const pageNumber = (value: unknown, fallback: number, max: number): number =>
  typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value)
    ? Math.min(Number(value), max)
    : fallback;
