import { BaseModel } from '@/models/Model';

export type PaymentEventResult = 'posted' | 'ignored' | 'flagged' | 'error';

/** Evenbooks M7a: a received provider event; unique (provider, provider_event_id) is the idempotency claim. */
export class ObPaymentEvent extends BaseModel {
  id!: number;
  provider!: string;
  providerEventId!: string;
  intentId?: number | null;
  type!: string;
  payloadSha256!: string;
  result!: PaymentEventResult;
  error?: string | null;
  receivedAt!: Date | string;

  static get tableName() {
    return 'ob_payment_events';
  }
}
