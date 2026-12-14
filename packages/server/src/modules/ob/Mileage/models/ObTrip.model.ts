import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3d: a logged trip (posts nothing). */
export class ObTrip extends BaseModel {
  tripDate!: Date | string;
  vehicleId!: number;
  /** DECIMAL(10,2), read as a string. */
  miles!: string | number;
  purposeType!: 'business' | 'personal';
  purpose?: string | null;
  startPlace?: string | null;
  endPlace?: string | null;
  customerId?: number | null;
  billable!: boolean | number;
  userId?: number | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_trips';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
