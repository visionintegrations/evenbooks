import { defaultTo } from 'lodash';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { Ledger } from '@/modules/Ledger/Ledger';
import { AccountNormal } from '@/interfaces/Account';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { RefundCreditNote } from '../models/RefundCreditNote';
import {
  lineTotalExcludingTax,
  roundedLineTax,
} from '@/modules/ob/SalesTax/documentTax.utils';
import { lineTrackingCategories } from '@/modules/ob/Dimensions/dimensions.utils';
import { homeAmount } from '@/modules/ob/Fx/fx-money';

/**
 * Evenbooks P4b: rounds every row to whole cents and puts the rounding remainder on the last
 * non-zero row, so a partial refund (rows scaled by an unrounded ratio) balances exactly once the ledger
 * stores each row. The first row (the refund itself) is already in cents and stays as is.
 * @param {ILedgerEntry[]} entries - Cash basis rows, the refund row first.
 * @returns {ILedgerEntry[]}
 */
const balanceInCents = (entries: ILedgerEntry[]): ILedgerEntry[] => {
  const toCents = (value: unknown) => Math.round((Number(value) || 0) * 100);
  const cents = entries.map((entry) => ({
    debit: toCents(entry.debit),
    credit: toCents(entry.credit),
  }));
  const remainder = cents.reduce((sum, row) => sum + row.credit - row.debit, 0);

  if (remainder !== 0 && cents.length > 1) {
    // The last row that carries an amount (a zero-amount line must not gain a stray cent).
    let target = cents.length - 1;
    for (let i = cents.length - 1; i >= 1; i -= 1) {
      if (cents[i].debit !== 0 || cents[i].credit !== 0) {
        target = i;
        break;
      }
    }
    const last = cents[target];
    if (last.debit > 0 || last.credit === 0) {
      last.debit += remainder;
    } else {
      last.credit -= remainder;
    }
  }
  return entries.map((entry, index) => ({
    ...entry,
    debit: cents[index].debit / 100,
    credit: cents[index].credit / 100,
  }));
};

/**
 * Records the cash basis journal entries of the credit note refund.
 * The cash basis reverses the income previously recognized on payments
 * when the credit note is actually refunded in cash.
 *
 * The entries mirror the income composition of the credit note (the income
 * accounts, discount, and other charges) scaled by the refunded proportion
 * of the credit note.
 */
export class RefundCreditNoteCashGL {
  private readonly refundCreditNote: RefundCreditNote;

  private discountAccountId: number;
  private adjustmentAccountId: number;
  private taxPayableAccountId: number;

  /**
   * Constructor method.
   * @param {RefundCreditNote} refundCreditNote - Refund credit note.
   */
  constructor(refundCreditNote: RefundCreditNote) {
    this.refundCreditNote = refundCreditNote;
  }

  /**
   * Sets the discount account id.
   * @param {number} discountAccountId - Discount account id.
   * @returns {RefundCreditNoteCashGL}
   */
  setDiscountAccountId(discountAccountId: number) {
    this.discountAccountId = discountAccountId;
    return this;
  }

  /**
   * Sets the other charges (adjustment) account id.
   * @param {number} adjustmentAccountId - Adjustment account id.
   * @returns {RefundCreditNoteCashGL}
   */
  setAdjustmentAccountId(adjustmentAccountId: number) {
    this.adjustmentAccountId = adjustmentAccountId;
    return this;
  }

  /**
   * Sets the tax payable account id (Evenbooks P4a).
   * @param {number} taxPayableAccountId - Tax payable account id.
   * @returns {RefundCreditNoteCashGL}
   */
  setTaxPayableAccountId(taxPayableAccountId: number) {
    this.taxPayableAccountId = taxPayableAccountId;
    return this;
  }

  /**
   * Retrieves the common journal entry of the cash basis entries.
   */
  private get cashEntriesCommonEntry() {
    return {
      credit: 0,
      debit: 0,

      currencyCode: this.refundCreditNote.currencyCode,
      exchangeRate: this.refundCreditNote.exchangeRate,

      transactionId: this.refundCreditNote.id,
      transactionType: 'RefundCreditNote',

      referenceNumber: this.refundCreditNote.referenceNo,

      date: this.refundCreditNote.date,
      createdAt: this.refundCreditNote.createdAt,

      note: this.refundCreditNote.description,
      branchId: this.refundCreditNote.branchId,

      indexGroup: 50,

      basis: AccountingBasis.Cash,
    };
  }

  /**
   * Retrieves the refunded proportion of the credit note.
   * The refund amount over the credit note total in local currency keeps
   * the cash basis entries balanced for partial refunds.
   * @returns {number}
   */
  private get refundRatio(): number {
    const creditNoteTotalLocal = defaultTo(
      this.refundCreditNote.creditNote?.totalLocal,
      0,
    );

    if (creditNoteTotalLocal <= 0) {
      return 0;
    }
    // Evenbooks M8-FX fx-3b: home over home (the refund converted at its rate).
    return this.refundAmountLocal / creditNoteTotalLocal;
  }

  /**
   * Evenbooks M8-FX fx-3b: the refund in home currency, round(amount x rate);
   * the stored amount at rate 1.
   * @returns {number}
   */
  private get refundAmountLocal(): number {
    return homeAmount(
      this.refundCreditNote.amount,
      this.refundCreditNote.exchangeRate,
    );
  }

  /**
   * Retrieves the withdrawal account (cash/bank) credit entry.
   * @returns {ILedgerEntry}
   */
  private get refundEntry(): ILedgerEntry {
    return {
      ...this.cashEntriesCommonEntry,
      credit: this.refundAmountLocal,
      accountId: this.refundCreditNote.fromAccountId,
      index: 1,
      accountNormal: AccountNormal.DEBIT,
    };
  }

  /**
   * Retrieves the cash basis entry of the given credit note item.
   * @param {ItemEntry} item - Credit note item entry.
   * @param {number} index - Item entry index.
   * @returns {ILedgerEntry}
   */
  private getCreditNoteItemEntry(item: ItemEntry, index: number): ILedgerEntry {
    const commonEntry = this.cashEntriesCommonEntry;
    const exchangeRate = defaultTo(
      this.refundCreditNote.creditNote?.exchangeRate,
      1,
    );

    return {
      ...commonEntry,
      debit: lineTotalExcludingTax(item) * exchangeRate * this.refundRatio,
      accountId: item.sellAccountId ?? item.item?.sellAccountId,
      note: item.description,
      index: index + 2,
      itemId: item.itemId,
      accountNormal: AccountNormal.CREDIT,
    };
  }

  /**
   * Evenbooks P4a (D1): the refunded share of a taxed line's tax, Dr Sales Tax Payable on the
   * refund date (cash basis), by the same ratio as the income lines.
   * @param {ItemEntry} item - Credit note item entry.
   * @param {number} index - Item entry index.
   * @returns {ILedgerEntry}
   */
  private getCreditNoteTaxEntry(item: ItemEntry, index: number): ILedgerEntry {
    const exchangeRate = defaultTo(
      this.refundCreditNote.creditNote?.exchangeRate,
      1,
    );

    return {
      ...this.cashEntriesCommonEntry,
      debit: roundedLineTax(item) * exchangeRate * this.refundRatio,
      accountId: this.taxPayableAccountId,
      index: index + 1,
      accountNormal: AccountNormal.CREDIT,
      taxRateId: item.taxRateId,
      taxRate: item.taxRate,
      trackingCategories: lineTrackingCategories(item),
    };
  }

  /**
   * Retrieves the discount entry mirroring the credit note discount.
   * @returns {ILedgerEntry[]}
   */
  private get discountEntry(): ILedgerEntry[] {
    const discountAmountLocal =
      this.refundCreditNote.creditNote?.discountAmountLocal;

    if (!discountAmountLocal) {
      return [];
    }
    return [
      {
        ...this.cashEntriesCommonEntry,
        credit: discountAmountLocal * this.refundRatio,
        accountId: this.discountAccountId,
        accountNormal: AccountNormal.CREDIT,
        index: 1,
      },
    ];
  }

  /**
   * Retrieves the other charges (adjustment) entry mirroring the credit note.
   * @returns {ILedgerEntry[]}
   */
  private get adjustmentEntry(): ILedgerEntry[] {
    const adjustmentLocal = this.refundCreditNote.creditNote?.adjustmentLocal;

    if (!adjustmentLocal) {
      return [];
    }
    const adjustmentAmount = Math.abs(adjustmentLocal) * this.refundRatio;

    return [
      {
        ...this.cashEntriesCommonEntry,
        credit: adjustmentLocal < 0 ? adjustmentAmount : 0,
        debit: adjustmentLocal > 0 ? adjustmentAmount : 0,
        accountId: this.adjustmentAccountId,
        accountNormal: AccountNormal.CREDIT,
        index: 1,
      },
    ];
  }

  /**
   * Retrieves the refund credit note cash basis GL entries.
   * @returns {ILedgerEntry[]}
   */
  public GLEntries(): ILedgerEntry[] {
    const creditNote = this.refundCreditNote.creditNote;

    if (!creditNote || this.refundRatio <= 0) {
      return [];
    }
    const itemsEntries = (creditNote.entries || []).map((item, index) =>
      this.getCreditNoteItemEntry(item, index),
    );
    const taxEntries = (creditNote.entries || [])
      .filter((item) => roundedLineTax(item) !== 0)
      .map((item, index) => this.getCreditNoteTaxEntry(item, index));

    return balanceInCents([
      this.refundEntry,
      ...this.discountEntry,
      ...this.adjustmentEntry,
      ...itemsEntries,
      ...taxEntries,
    ]);
  }

  /**
   * Retrieves the refund credit note cash basis ledger.
   * @returns {Ledger}
   */
  public getLedger = (): Ledger => {
    return new Ledger(this.GLEntries());
  };
}
