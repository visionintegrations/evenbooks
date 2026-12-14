import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3a: an expense account mapped to a 1099 box. */
export class ObTaxFormAccountBox extends BaseModel {
  accountId!: number;
  box!: string;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_tax_form_account_boxes';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
