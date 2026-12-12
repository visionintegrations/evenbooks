import { BaseModel } from '@/models/Model';

/** Evenbooks A4: customer fields the engine lacks (1:1 with `contacts`). */
export class ObCustomerProfile extends BaseModel {
  customerId!: number;
  paymentTermId?: number | null;
  parentCustomerId?: number | null;
  billWithParent!: boolean;
  taxExempt!: boolean;
  taxExemptReason?: string | null;
  taxExemptionDetails?: string | null;
  creditLimit?: number | null;

  static get tableName() {
    return 'ob_customer_profiles';
  }

  static get idColumn() {
    return 'customer_id';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
