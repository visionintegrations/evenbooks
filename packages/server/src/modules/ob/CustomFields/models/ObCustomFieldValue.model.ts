import { BaseModel } from '@/models/Model';

/** Evenbooks M7.4a: one custom field value on one record. Never feeds the ledger. */
export class ObCustomFieldValue extends BaseModel {
  fieldId!: number;
  entityType!: string;
  entityId!: number;
  valueText!: string | null;
  valueNumber!: string | null;
  valueDate!: string | Date | null;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_custom_field_values';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
