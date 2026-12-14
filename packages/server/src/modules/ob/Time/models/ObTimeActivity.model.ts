import { BaseModel } from '@/models/Model';

/** Evenbooks M7.2: a time activity (non-posting; billable time is pulled onto invoices). */
export class ObTimeActivity extends BaseModel {
  workerType!: 'employee' | 'vendor';
  workerId!: number;
  date!: Date | string;
  customerId?: number | null;
  projectId?: number | null;
  itemId?: number | null;
  description?: string | null;
  minutes!: number;
  startTime?: string | null;
  endTime?: string | null;
  breakMinutes?: number | null;
  billable!: boolean | number;
  billRate?: number | string | null;
  costRate?: number | string | null;
  trackingCategories?: unknown;
  timesheetGroupId?: string | null;
  status!: 'unbilled' | 'billed';
  invoiceId?: number | null;
  invoiceLineIndex?: number | null;
  billedAt?: Date | string | null;
  createdBy?: number | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_time_activities';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get jsonAttributes() {
    return ['trackingCategories'];
  }
}
