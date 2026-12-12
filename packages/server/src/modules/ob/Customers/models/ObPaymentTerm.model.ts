import { BaseModel } from '@/models/Model';

/** Evenbooks A4: an entry in the payment terms list (Net 30, Due on receipt, …). */
export class ObPaymentTerm extends BaseModel {
  name!: string;
  type!: 'days' | 'day_of_month';
  dueDays?: number | null;
  dayOfMonth?: number | null;
  dueNextMonthWithinDays?: number | null;
  active!: boolean;
  isDefault!: boolean;

  static get tableName() {
    return 'ob_payment_terms';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
