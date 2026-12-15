import { SaleInvoice } from '../../models/SaleInvoice';
import { ILedger } from '@/modules/Ledger/types/Ledger.types';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountNormal } from '@/interfaces/Account';
import { Ledger } from '@/modules/Ledger/Ledger';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { writeoffHomeAmount } from '@/modules/ob/Fx/fx-writeoff';

export class SaleInvoiceWriteoffGL {
  private saleInvoiceModel: SaleInvoice;
  private ARAccountId: number;
  private homeCurrency: string | null = null;

  /**
   * Sets the sale invoice model.
   * @param {SaleInvoice} saleInvoiceModel -
   */
  constructor(saleInvoiceModel: SaleInvoice) {
    this.saleInvoiceModel = saleInvoiceModel;
  }

  /**
   * Sets the A/R account ID.
   * @param {number} ARAccountId -
   */
  setARAccountId(ARAccountId: number) {
    this.ARAccountId = ARAccountId;
    return this;
  }

  /**
   * Sets the home (base) currency the write-off is posted in.
   * @param {string | null} homeCurrency -
   */
  setHomeCurrency(homeCurrency: string | null) {
    this.homeCurrency = homeCurrency;
    return this;
  }

  /**
   * Evenbooks P9b: the written-off amount in home currency, exact (the same
   * amount the `writtenoff` audit entry records). A foreign rate on a
   * 3-decimal home currency keeps the float product, which the ledger
   * balance guard rounds per entry to 3 decimals.
   * @returns {number}
   */
  private get writtenoffAmountHome(): number {
    const { writtenoffAmount, exchangeRate } = this.saleInvoiceModel;
    return (
      writeoffHomeAmount(writtenoffAmount, exchangeRate, this.homeCurrency) ??
      writtenoffAmount * exchangeRate
    );
  }

  /**
   * Retrieves the invoice write-off common GL entry.
   * @param {ISaleInvoice} saleInvoice
   */
  private get invoiceWriteoffGLCommonEntry() {
    return {
      // The write-off entries are dated on the write-off date, not the invoice
      // date, so they land in the period the bad debt was recognized.
      date:
        this.saleInvoiceModel.writtenoffAt ?? this.saleInvoiceModel.invoiceDate,

      currencyCode: this.saleInvoiceModel.currencyCode,
      exchangeRate: this.saleInvoiceModel.exchangeRate,

      transactionId: this.saleInvoiceModel.id,
      transactionType: 'InvoiceWriteOff',
      transactionNumber: this.saleInvoiceModel.invoiceNo,

      referenceNo: this.saleInvoiceModel.referenceNo,
      branchId: this.saleInvoiceModel.branchId,

      // The write-off credits the account receivable and debits the bad debt
      // expense without any cash movement, hence it is an accrual basis entry
      // and it is excluded from the cash basis reports.
      basis: AccountingBasis.Accrual,
    };
  }

  /**
   * Retrieves the invoice write-off receiveable GL entry.
   * @param {number} ARAccountId
   * @param {ISaleInvoice} saleInvoice
   * @returns {ILedgerEntry}
   */
  private get invoiceWriteoffGLReceivableEntry(): ILedgerEntry {
    const commontEntry = this.invoiceWriteoffGLCommonEntry;

    return {
      ...commontEntry,
      credit: this.writtenoffAmountHome,
      accountId: this.ARAccountId,
      contactId: this.saleInvoiceModel.customerId,
      debit: 0,
      index: 1,
      indexGroup: 300,
      accountNormal:
        this.saleInvoiceModel.writtenoffExpenseAccount.accountNormal,
    };
  }

  /**
   * Retrieves the invoice write-off expense GL entry.
   * @param {ISaleInvoice} saleInvoice
   * @returns {ILedgerEntry}
   */
  private get invoiceWriteoffGLExpenseEntry(): ILedgerEntry {
    const commontEntry = this.invoiceWriteoffGLCommonEntry;

    return {
      ...commontEntry,
      debit: this.writtenoffAmountHome,
      accountId: this.saleInvoiceModel.writtenoffExpenseAccountId,
      credit: 0,
      index: 2,
      indexGroup: 300,
      accountNormal: AccountNormal.DEBIT,
    };
  }

  /**
   * Retrieves the invoice write-off GL entries.
   * @returns {ILedgerEntry[]}
   */
  public getInvoiceWriteoffGLEntries(): ILedgerEntry[] {
    const creditEntry = this.invoiceWriteoffGLExpenseEntry;
    const debitEntry = this.invoiceWriteoffGLReceivableEntry;

    return [debitEntry, creditEntry];
  }

  /**
   * Retrieves the invoice write-off ledger.
   * @param {number} ARAccountId
   * @param {ISaleInvoice} saleInvoice
   * @returns {Ledger}
   */
  public getInvoiceWriteoffLedger(): ILedger {
    const entries = this.getInvoiceWriteoffGLEntries();

    return new Ledger(entries);
  }
}
