import { SystemModel } from '@/modules/System/models/SystemModel';
import type { ObAuthEventType } from '../Security.constants';

/** Evenbooks M8a (system DB): sign-in and two-step audit event. */
export class ObAuthEvent extends SystemModel {
  id!: number;
  userId!: number | null;
  actorUserId!: number | null;
  tenantId!: number | null;
  event!: ObAuthEventType;
  detail!: string | null;
  ip!: string | null;
  userAgent!: string | null;
  createdAt!: Date;

  static get tableName() {
    return 'ob_auth_events';
  }
}
