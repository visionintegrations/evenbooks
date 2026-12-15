import { BaseModel } from '@/models/Model';

/** Evenbooks M8-FX: a stored exchange rate (home units per one foreign unit) for a currency on a date. */
export class ObExchangeRate extends BaseModel {
  currencyCode!: string;
  date!: string | Date;
  /** DECIMAL(19,9), returned by the driver as a string. */
  rate!: string;
  source!: 'manual' | 'feed';
  userId?: number | null;

  static get tableName() {
    return 'ob_exchange_rates';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
