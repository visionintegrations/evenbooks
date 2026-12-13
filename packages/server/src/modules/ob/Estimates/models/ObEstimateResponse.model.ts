import { BaseModel } from '@/models/Model';

/** Evenbooks B2: how the customer (or a user) responded to an estimate, and manual closing. */
export class ObEstimateResponse extends BaseModel {
  estimateId!: number;
  acceptedBy?: string | null;
  acceptedAt?: Date | string | null;
  declinedBy?: string | null;
  declinedAt?: Date | string | null;
  declineReason?: string | null;
  respondedVia?: 'link' | 'manual' | null;
  respondedIp?: string | null;
  closedAt?: Date | string | null;
  closedBy?: number | null;

  static get tableName() {
    return 'ob_estimate_responses';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
