import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3a: a vendor's 1099 flag and encrypted tax ID. */
export class ObVendorTaxProfile extends BaseModel {
  vendorId!: number;
  trackPayments!: boolean | number;
  taxIdType?: 'ein' | 'ssn' | null;
  taxIdEncrypted?: string | null;
  taxIdLast4?: string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_vendor_tax_profiles';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
