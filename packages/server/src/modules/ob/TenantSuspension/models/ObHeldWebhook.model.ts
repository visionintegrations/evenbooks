import { SystemModel } from '@/modules/System/models/SystemModel';

/** Evenbooks (system DB): a verified provider event that is not applied yet. */
export class ObHeldWebhook extends SystemModel {
  id!: number;
  tenantId!: number;
  source!: string;
  eventId!: string;
  orderKey!: string;
  /** JSON: only what applying the event needs. */
  payload!: string;
  occurredAt!: Date;
  receivedAt!: Date;
  status!: 'waiting' | 'failed';
  attempts!: number;
  lastError!: string | null;
  nextAttemptAt!: Date | null;

  static get tableName() {
    return 'ob_held_webhooks';
  }
}
