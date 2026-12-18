import { SystemModel } from '@/modules/System/models/SystemModel';
import type { FeedbackKind, FeedbackStatus } from '../Feedback.constants';

/**
 * Evenbooks beta feedback (system DB). The tenant and user ids stay here; they
 * are never sent to GitHub.
 */
export class ObFeedback extends SystemModel {
  id!: number;
  tenantId!: number | null;
  userId!: number;
  kind!: FeedbackKind;
  message!: string;
  page!: string;
  appVersion!: string;
  status!: FeedbackStatus;
  attempts!: number;
  issueNumber!: number | null;
  lastError!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
  sentAt!: Date | null;

  static get tableName() {
    return 'ob_feedback';
  }
}
