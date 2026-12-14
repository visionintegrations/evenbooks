import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3d: a vehicle trips are logged against. */
export class ObVehicle extends BaseModel {
  name!: string;
  description?: string | null;
  active!: boolean | number;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_vehicles';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
