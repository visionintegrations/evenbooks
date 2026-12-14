import { BaseModel } from '@/models/Model';

/** Evenbooks M7.2: a minimal employee record (time and labor cost; no payroll). */
export class ObEmployee extends BaseModel {
  displayName!: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  active!: boolean | number;
  defaultBillRate?: number | string | null;
  notes?: string | null;

  static get tableName() {
    return 'ob_employees';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
