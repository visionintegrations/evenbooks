import { BaseModel } from '@/models/Model';
import type { ObEntityType } from '../../Search/ObEntityTypes';

/** Evenbooks A6: one record's id in an external system. */
export class ObExternalId extends BaseModel {
  entityType!: ObEntityType;
  /** NULL while an upsert's claim is unfilled; read paths ignore such rows. */
  entityId!: number | null;
  claimedAt?: Date | null;
  claimToken?: string | null;
  source!: string;
  externalId!: string;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_external_ids';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
