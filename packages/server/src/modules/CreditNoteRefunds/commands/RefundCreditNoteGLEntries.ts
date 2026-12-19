import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Inject, Injectable } from '@nestjs/common';
import { RefundCreditNote } from '../models/RefundCreditNote';
import { Ledger } from '@/modules/Ledger/Ledger';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountNormal } from '@/interfaces/Account';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { AccountRepository } from '@/modules/Accounts/repositories/Account.repository';
import { RefundCreditNoteCashGL } from './RefundCreditNoteCashGL';

@Injectable()
export class RefundCreditNoteGLEntries {
  constructor(
    private readonly ledgerStorage: LedgerStorageService,
    private readonly accountRepository: AccountRepository,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(RefundCreditNote.name)
    private readonly refundCreditNoteModel: TenantModelProxy<
      typeof RefundCreditNote
    >,

    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
  ) {}

  /**
   * Retrieves the refund credit common GL entry.
   * @param {IRefundCreditNote} refundCreditNote
   * @returns
   */
  private getRefundCreditCommonGLEntry = (
    refundCreditNote: RefundCreditNote,
  ) => {
    return {
      currencyCode: refundCreditNote.currencyCode,
      exchangeRate: refundCreditNote.exchangeRate,

      transactionType: 'RefundCreditNote',
      transactionId: refundCreditNote.id,
      date: refundCreditNote.date,
      userId: refundCreditNote.userId,

      referenceNumber: refundCreditNote.referenceNo,

      createdAt: refundCreditNote.createdAt,
      indexGroup: 10,

      credit: 0,
      debit: 0,

      note: refundCreditNote.description,
      branchId: refundCreditNote.branchId,

      basis: AccountingBasis.Accrual,
    };
  };

  /**
   * Retrieves the refudn credit receivable GL entry.
   * @param   {IRefundCreditNote} refundCreditNote
   * @param   {number} ARAccountId
   * @returns {ILedgerEntry}
   */
  private getRefundCreditGLReceivableEntry = (
    refundCreditNote: RefundCreditNote,
    ARAccountId: number,
  ): ILedgerEntry => {
    const commonEntry = this.getRefundCreditCommonGLEntry(refundCreditNote);

    return {
      ...commonEntry,
      debit: refundCreditNote.amount,
      accountId: ARAccountId,
      contactId: refundCreditNote.creditNote.customerId,
      index: 1,
      accountNormal: AccountNormal.DEBIT,
    };
  };

  /**
   * Retrieves the refund credit withdrawal GL entry.
   * @param   {number} refundCreditNote
   * @returns {ILedgerEntry}
   */
  private getRefundCreditGLWithdrawalEntry = (
    refundCreditNote: RefundCreditNote,
  ): ILedgerEntry => {
    const commonEntry = this.getRefundCreditCommonGLEntry(refundCreditNote);

    return {
      ...commonEntry,
      credit: refundCreditNote.amount,
      accountId: refundCreditNote.fromAccountId,
      index: 2,
      accountNormal: AccountNormal.DEBIT,
    };
  };

  /**
   * Retrieve the refund credit note GL entries.
   * @param {IRefundCreditNote} refundCreditNote
   * @param {number} receivableAccount
   * @returns {ILedgerEntry[]}
   */
  public getRefundCreditGLEntries(
    refundCreditNote: RefundCreditNote,
    ARAccountId: number,
  ): ILedgerEntry[] {
    const receivableEntry = this.getRefundCreditGLReceivableEntry(
      refundCreditNote,
      ARAccountId,
    );
    const withdrawalEntry =
      this.getRefundCreditGLWithdrawalEntry(refundCreditNote);

    return [receivableEntry, withdrawalEntry];
  }

  /**
   * Retrieves the cash basis ledger of the refund.
   * @param {RefundCreditNote} refundCreditNote
   * @param {Knex.Transaction} trx
   * @returns {Promise<Ledger>}
   */
  private getRefundCreditNoteCashLedger = async (
    refundCreditNote: RefundCreditNote,
    trx?: Knex.Transaction,
  ): Promise<Ledger> => {
    // Find or create the discount account.
    const discountAccount =
      await this.accountRepository.findOrCreateDiscountAccount({}, trx);
    // Find or create the other charges (adjustment) account.
    const adjustmentAccount =
      await this.accountRepository.findOrCreateOtherChargesAccount({}, trx);

    // Evenbooks P4a (D1): the tax payable account for the refunded tax share.
    const taxPayableAccount =
      await this.accountRepository.findOrCreateTaxPayable({}, trx);

    const refundCreditNoteCashGL = new RefundCreditNoteCashGL(refundCreditNote)
      .setDiscountAccountId(discountAccount.id)
      .setAdjustmentAccountId(adjustmentAccount.id)
      .setTaxPayableAccountId(taxPayableAccount.id);

    return refundCreditNoteCashGL.getLedger();
  };

  /**
   * Retrieves the refund credit note general ledger.
   * The ledger contains both the accrual basis entries (A/R/payment) and
   * the cash basis entries (withdrawal/income) flagged by the basis.
   * @param {RefundCreditNote} refundCreditNote - Refund credit note.
   * @param {number} ARAccountId - A/R account id.
   * @param {Knex.Transaction} trx - Knex transaction.
   * @returns {Promise<Ledger>}
   */
  public getRefundCreditNoteGLedger = async (
    refundCreditNote: RefundCreditNote,
    ARAccountId: number,
    trx?: Knex.Transaction,
  ): Promise<Ledger> => {
    // Accrual basis ledger entries.
    const accrualLedger = new Ledger(
      this.getRefundCreditGLEntries(refundCreditNote, ARAccountId),
    );

    // Cash basis ledger entries.
    const cashLedger = await this.getRefundCreditNoteCashLedger(
      refundCreditNote,
      trx,
    );

    return new Ledger([
      ...accrualLedger.getEntries(),
      ...cashLedger.getEntries(),
    ]);
  };

  /**
   * Creates refund credit GL entries.
   * @param {IRefundCreditNote} refundCreditNote
   * @param {Knex.Transaction} trx
   */
  public createRefundCreditGLEntries = async (
    refundCreditNoteId: number,
    trx?: Knex.Transaction,
  ) => {
    // Retrieve the refund with associated credit note and items.
    const refundCreditNote = await this.refundCreditNoteModel()
      .query(trx)
      .findById(refundCreditNoteId)
      .withGraphFetched('creditNote.entries.item');

    // Receivable account A/R.
    const receivableAccount = await this.accountModel()
      .query()
      .findOne('slug', 'accounts-receivable');

    // Retrieve refund credit ledger entries.
    const ledger = await this.getRefundCreditNoteGLedger(
      refundCreditNote,
      receivableAccount.id,
      trx,
    );

    // Saves refund ledger entries.
    await this.ledgerStorage.commit(ledger, trx);
  };

  /**
   * Evenbooks: rewrites the cash basis entries of the refunds of the given
   * credit note, they mirror its lines. The accrual entries do not depend on the
   * lines and stay, as their bank row may be reconciled.
   * @param {number} creditNoteId
   * @param {Knex.Transaction} trx
   */
  public rewriteRefundsCashGLEntries = async (
    creditNoteId: number,
    trx?: Knex.Transaction,
  ) => {
    // A voided refund has no amount, its entries and their reversal stay.
    const refunds = await this.refundCreditNoteModel()
      .query(trx)
      .where('creditNoteId', creditNoteId)
      .where('amount', '>', 0)
      .withGraphFetched('creditNote.entries.item');

    for (const refund of refunds) {
      const staleEntries = await this.accountTransactionModel()
        .query(trx)
        .modify('filterByReference', refund.id, 'RefundCreditNote')
        .where('basis', AccountingBasis.Cash)
        .forUpdate()
        .withGraphFetched('account');

      await this.ledgerStorage.delete(
        Ledger.fromTransactions(staleEntries).reverse(),
        trx,
      );
      const cashLedger = await this.getRefundCreditNoteCashLedger(refund, trx);
      await this.ledgerStorage.commit(cashLedger, trx);
    }
  };

  /**
   * Reverts refund credit note GL entries.
   * @param {number} refundCreditNoteId
   * @param {number} receivableAccount
   * @param {Knex.Transaction} trx
   */
  public revertRefundCreditGLEntries = async (
    refundCreditNoteId: number,
    trx?: Knex.Transaction,
  ) => {
    await this.ledgerStorage.deleteByReference(
      refundCreditNoteId,
      'RefundCreditNote',
      trx,
    );
  };
}
