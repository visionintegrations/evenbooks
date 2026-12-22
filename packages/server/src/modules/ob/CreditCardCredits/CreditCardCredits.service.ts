import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { Contact } from '@/modules/Contacts/models/Contact';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import {
  fromMilli,
  isBalanced,
  reverseStoredRows,
  toMilli,
} from '@/modules/ob/BankDeposits/BankDeposits.utils';
import { BankReconciliation } from '@/modules/BankingReconciliation/models/BankReconciliation';
import { BankReconciliationTransaction } from '@/modules/BankingReconciliation/models/BankReconciliationTransaction';
import { untickDocumentFromDrafts } from '@/modules/ob/BankFeed/untickDrafts';
import { ObCreditCardCredit } from './models/ObCreditCardCredit.model';
import { ObCreditCardCreditLine } from './models/ObCreditCardCreditLine.model';
import {
  CREDIT_CARD_CREDIT_REFERENCE,
  CreditCardCreditError,
  buildCreditCardCreditEntries,
  cardCreditError,
  computeCreditTotal,
} from './CreditCardCredits.utils';
import {
  CreateCreditCardCreditDto,
  GetCreditCardCreditsQueryDto,
  VoidCreditCardCreditDto,
} from './dtos/CreditCardCredit.dto';

/** Evenbooks M8 P2: credit card credits (create, read, void, delete = void + hide). */
@Injectable()
export class CreditCardCreditsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,

    @Inject(ObCreditCardCredit.name)
    private readonly creditModel: TenantModelProxy<typeof ObCreditCardCredit>,

    @Inject(ObCreditCardCreditLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObCreditCardCreditLine>,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,

    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,

    @Inject(BankReconciliationTransaction.name)
    private readonly reconciledModel: TenantModelProxy<
      typeof BankReconciliationTransaction
    >,

    @Inject(BankReconciliation.name)
    private readonly reconciliationModel: TenantModelProxy<
      typeof BankReconciliation
    >,
  ) {}

  public async getCredits(query: GetCreditCardCreditsQueryDto = {}) {
    const page = query.page || 1;
    const pageSize = query.pageSize || 50;
    const { results, total } = await this.creditModel()
      .query()
      .whereNull('deleted_at')
      .onBuild((q) => {
        if (query.includeVoided === false) q.whereNull('voided_at');
        if (query.cardAccountId)
          q.where('card_account_id', query.cardAccountId);
      })
      .withGraphFetched('lines(orderByIndex)')
      .modifiers({ orderByIndex: (q) => q.orderBy('index') })
      .orderBy([
        { column: 'credit_date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .page(page - 1, pageSize);
    return { credits: results, pagination: { page, pageSize, total } };
  }

  public async getCredit(id: number, trx?: Knex.Transaction) {
    const credit = await this.creditModel()
      .query(trx)
      .findById(id)
      .whereNull('deleted_at')
      .withGraphFetched('lines(orderByIndex)')
      .modifiers({ orderByIndex: (q) => q.orderBy('index') });
    if (!credit) {
      throw cardCreditError(CreditCardCreditError.CARD_CREDIT_NOT_FOUND);
    }
    return credit;
  }

  public createCredit(dto: CreateCreditCardCreditDto) {
    return this.uow.withTransaction((trx) =>
      this.createInTransaction(dto, trx),
    );
  }

  private async createInTransaction(
    dto: CreateCreditCardCreditDto,
    trx: Knex.Transaction,
  ) {
    const creditDate = moment(dto.creditDate).format('YYYY-MM-DD');
    await this.lockingGuard.transactionsLockingGuard(
      creditDate,
      TransactionsLockingGroup.Financial,
    );
    const meta = await this.tenancyContext.getTenantMetadata();
    const baseCurrency = meta?.baseCurrency;

    const card = await this.accountModel()
      .query(trx)
      .findById(dto.cardAccountId);
    if (
      !card ||
      !card.active ||
      card.accountType !== ACCOUNT_TYPE.CREDIT_CARD
    ) {
      throw cardCreditError(CreditCardCreditError.CARD_CREDIT_ACCOUNT_INVALID);
    }
    if (
      card.currencyCode &&
      baseCurrency &&
      card.currencyCode !== baseCurrency
    ) {
      throw cardCreditError(
        CreditCardCreditError.CARD_CREDIT_CURRENCY_UNSUPPORTED,
      );
    }
    const lines = dto.lines || [];
    const total = computeCreditTotal(lines);
    const accounts = await this.loadLineAccounts(
      lines.map((l) => l.accountId),
      card.id,
      baseCurrency,
      trx,
    );
    if (dto.payeeId != null) {
      const payee = await this.contactModel().query(trx).findById(dto.payeeId);
      if (!payee || payee.contactService !== 'vendor') {
        throw cardCreditError(CreditCardCreditError.CARD_CREDIT_PAYEE_INVALID);
      }
    }

    const lineRows = lines.map((l, i) => ({
      index: i + 1,
      accountId: l.accountId,
      description: l.description ?? null,
      amount: fromMilli(toMilli(l.amount)),
    }));
    const credit = await this.creditModel()
      .query(trx)
      .insertGraphAndFetch({
        cardAccountId: card.id,
        payeeId: dto.payeeId ?? null,
        creditDate,
        referenceNo: dto.referenceNo ?? null,
        memo: dto.memo ?? null,
        total,
        currencyCode: baseCurrency || card.currencyCode,
        branchId: dto.branchId ?? null,
        userId: this.cls.get('userId') ?? null,
        lines: lineRows,
      } as any);

    const normals = Object.fromEntries(
      [card, ...accounts].map((a) => [a.id, a.accountNormal]),
    );
    const entries = buildCreditCardCreditEntries(
      credit as any,
      lineRows,
      normals,
    );
    await this.ledgerStorage.commit(new Ledger(entries), trx);
    return this.getCredit(credit.id, trx);
  }

  /** Category accounts: active, not the card itself, not A/R or A/P, home currency. */
  private async loadLineAccounts(
    ids: number[],
    cardId: number,
    baseCurrency: string | undefined,
    trx: Knex.Transaction,
  ) {
    const unique = [...new Set(ids)];
    if (unique.some((id) => !id)) {
      throw cardCreditError(
        CreditCardCreditError.CARD_CREDIT_LINE_ACCOUNT_INVALID,
      );
    }
    const accounts = await this.accountModel().query(trx).whereIn('id', unique);
    const bad =
      accounts.length !== unique.length ||
      accounts.some(
        (a) =>
          !a.active ||
          a.id === cardId ||
          [
            ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE,
            ACCOUNT_TYPE.ACCOUNTS_PAYABLE,
          ].includes(a.accountType),
      );
    if (bad) {
      throw cardCreditError(
        CreditCardCreditError.CARD_CREDIT_LINE_ACCOUNT_INVALID,
      );
    }
    if (
      accounts.some(
        (a) =>
          a.currencyCode && baseCurrency && a.currencyCode !== baseCurrency,
      )
    ) {
      throw cardCreditError(
        CreditCardCreditError.CARD_CREDIT_CURRENCY_UNSUPPORTED,
      );
    }
    return accounts;
  }

  public voidCredit(id: number, dto: VoidCreditCardCreditDto = {}) {
    return this.uow.withTransaction(async (trx) => {
      await this.voidInTransaction(id, dto.reason, trx);
      return this.getCredit(id, trx);
    });
  }

  /**
   * Void: reversing GL rows built from the STORED rows (originals kept); document kept as voided.
   * Refused while reconciled; ticks in a reconciliation in progress are removed.
   */
  private async voidInTransaction(
    id: number,
    reason: string | undefined,
    trx: Knex.Transaction,
  ) {
    const credit = await this.creditModel()
      .query(trx)
      .findById(id)
      .whereNull('deleted_at')
      .forUpdate();
    if (!credit) {
      throw cardCreditError(CreditCardCreditError.CARD_CREDIT_NOT_FOUND);
    }
    if (credit.voidedAt) {
      throw cardCreditError(CreditCardCreditError.CARD_CREDIT_ALREADY_VOIDED);
    }
    const reconciled = await this.reconciledModel()
      .query(trx)
      .where('referenceType', CREDIT_CARD_CREDIT_REFERENCE)
      .where('referenceId', id)
      .first();
    if (reconciled) {
      throw cardCreditError(CreditCardCreditError.CARD_CREDIT_RECONCILED, {
        reconciliationId: reconciled.reconciliationId,
      });
    }
    await this.lockingGuard.transactionsLockingGuard(
      credit.creditDate as any,
      TransactionsLockingGroup.Financial,
    );
    const stored = await this.transactionModel()
      .query(trx)
      .where('referenceType', CREDIT_CARD_CREDIT_REFERENCE)
      .where('referenceId', id)
      .withGraphFetched('account');
    if (!stored.length) {
      throw cardCreditError(
        CreditCardCreditError.CARD_CREDIT_LEDGER_ROWS_MISSING,
      );
    }
    const reversal = reverseStoredRows(stored as any);
    if (!isBalanced(reversal)) {
      throw cardCreditError(
        CreditCardCreditError.CARD_CREDIT_LEDGER_UNBALANCED,
      );
    }
    await untickDocumentFromDrafts(
      {
        reconciliationModel: this.reconciliationModel,
        ledgerModel: this.transactionModel,
      },
      {
        accountIds: [...new Set(stored.map((r) => r.accountId))],
        referenceType: CREDIT_CARD_CREDIT_REFERENCE,
        referenceId: id,
      },
      trx,
    );
    await this.ledgerStorage.commit(new Ledger(reversal), trx);
    await this.creditModel()
      .query(trx)
      .findById(id)
      .patch({
        voidedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        voidedBy: this.cls.get('userId') ?? null,
        voidReason: reason ?? null,
      } as any);
  }

  /** Delete = void (if needed) + hide. The ledger keeps the original rows and their reversal. */
  public deleteCredit(id: number) {
    return this.uow.withTransaction(async (trx) => {
      const credit = await this.getCredit(id, trx);
      if (!credit.voidedAt) {
        await this.voidInTransaction(id, 'Deleted', trx);
      }
      await this.creditModel()
        .query(trx)
        .findById(id)
        .patch({ deletedAt: moment().format('YYYY-MM-DD HH:mm:ss') } as any);
      return { id };
    });
  }
}
