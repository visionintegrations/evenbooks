import { SystemModel } from '@/modules/System/models/SystemModel';

/** Evenbooks system admin (system DB): one use of the API, or a refused attempt. */
export class ObSystemAudit extends SystemModel {
  id!: number;
  userId!: number;
  email!: string | null;
  ip!: string | null;
  outcome!: 'allowed' | 'refused';
  action!: string;
  target!: string | null;
  reason!: string | null;
  /** Why a change was refused. Refused access has its cause in `reason`. */
  refusalCode!: string | null;
  throttleKey!: string | null;
  createdAt!: Date;

  static get tableName() {
    return 'ob_system_audit';
  }
}
