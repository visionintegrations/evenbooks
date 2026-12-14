import { BaseModel } from '@/models/Model';
import type { FilingFrequency, TaxDocType } from '../SalesTax.utils';

/** Evenbooks C2: a sales tax agency (who the tax is owed to, and how often it is filed). */
export class ObTaxAgency extends BaseModel {
  name!: string;
  filingFrequency!: FilingFrequency;
  startDate!: Date | string;
  reportingMethod!: 'accrual' | 'cash';
  registrationNumber?: string | null;
  liabilityAccountId!: number;
  active!: boolean;

  static get tableName() {
    return 'ob_tax_agencies';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}

/** Evenbooks C2: which agency a (simple or component) engine tax rate is owed to. */
export class ObTaxRateAgency extends BaseModel {
  taxRateId!: number;
  agencyId!: number;

  static get tableName() {
    return 'ob_tax_rate_agencies';
  }

  get timestamps() {
    return [];
  }
}

/** Evenbooks C2: one component of a combined rate (rate snapshot at creation). */
export class ObTaxRateComponent extends BaseModel {
  combinedTaxRateId!: number;
  componentTaxRateId!: number;
  rate!: number;
  index!: number;

  static get tableName() {
    return 'ob_tax_rate_components';
  }

  get timestamps() {
    return [];
  }
}

/** Evenbooks C2: a filed return for one agency period, with the amounts at filing. */
export class ObTaxFiling extends BaseModel {
  agencyId!: number;
  periodStart!: Date | string;
  periodEnd!: Date | string;
  filedAt!: Date | string;
  filedBy?: number | null;
  collected!: number;
  adjusted!: number;
  paid!: number;
  owed!: number;
  unfiledAt?: Date | string | null;
  unfiledBy?: number | null;

  static get tableName() {
    return 'ob_tax_filings';
  }

  get timestamps() {
    return [];
  }

  static get modifiers() {
    return {
      /** Filings in force (not unfiled). */
      active(query: any) {
        query.whereNull('unfiled_at');
      },
    };
  }
}

/** Evenbooks C2: a sales tax payment or adjustment against an agency period. */
export class ObTaxPayment extends BaseModel {
  type!: TaxDocType;
  agencyId!: number;
  periodStart!: Date | string;
  periodEnd!: Date | string;
  date!: Date | string;
  amount!: number;
  bankAccountId?: number | null;
  accountId?: number | null;
  reason?: string | null;
  referenceNo?: string | null;
  memo?: string | null;
  currencyCode!: string;
  userId?: number | null;
  voidedAt?: Date | string | null;
  voidedBy?: number | null;
  voidReason?: string | null;

  static get tableName() {
    return 'ob_tax_payments';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get virtualAttributes() {
    return ['status'];
  }

  get status() {
    return this.voidedAt ? 'voided' : 'posted';
  }
}
