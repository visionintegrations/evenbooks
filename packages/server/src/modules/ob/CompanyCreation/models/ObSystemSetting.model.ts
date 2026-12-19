import { SystemModel } from '@/modules/System/models/SystemModel';

/** Evenbooks (system DB): a setting of the whole installation. */
export class ObSystemSetting extends SystemModel {
  id!: number;
  name!: string;
  value!: string;
  updatedBy!: number | null;
  updatedAt!: Date;

  static get tableName() {
    return 'ob_system_settings';
  }
}
