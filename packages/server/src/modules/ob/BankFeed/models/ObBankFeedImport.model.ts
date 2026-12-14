import { BaseModel } from '@/models/Model';

/** Evenbooks C1: one bank-statement file import. */
export class ObBankFeedImport extends BaseModel {
  accountId!: number;
  provider!: string;
  format!: 'ofx' | 'csv';
  fileName?: string | null;
  batch!: string;
  rowsTotal!: number;
  rowsImported!: number;
  rowsDuplicate!: number;
  statementBalance?: number | null;
  statementBalanceDate?: string | Date | null;
  userId?: number | null;
  createdAt?: string | Date;

  static get tableName() {
    return 'ob_bank_feed_imports';
  }

  get timestamps() {
    return [];
  }
}
