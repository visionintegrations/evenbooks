import { BaseModel } from '@/models/Model';

/** Evenbooks M7.2: a customer's project (the upstream `projects` table, adopted). */
export class ObProject extends BaseModel {
  name!: string;
  contactId!: number;
  startDate?: Date | string | null;
  deadline?: Date | string | null;
  description?: string | null;
  costEstimate?: number | string | null;
  status!: 'in_progress' | 'completed' | 'canceled';
  completedAt?: Date | string | null;
  createdBy?: number | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'projects';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
