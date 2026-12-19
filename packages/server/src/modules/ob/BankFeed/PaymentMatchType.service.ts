import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Knex } from 'knex';
import { Account } from '@/modules/Accounts/models/Account.model';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { GetMatchedTransactionsByType } from '@/modules/BankingMatching/queries/GetMatchedTransactionsByType';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import { BillPayment } from '@/modules/BillPayments/models/BillPayment';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { UNDEPOSITED_FUNDS_SLUG } from '@/modules/ob/BankDeposits/UndepositedFunds.service';
import type {
  GetMatchedTransactionsFilter,
  IMatchTransactionDTO,
  MatchedTransactionPOJO,
} from '@/modules/BankingMatching/types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { BankFeedCommonService } from './BankFeedCommon.service';
import {
  BILL_PAYMENT_MATCH_TYPE,
  PAYMENT_RECEIVED_MATCH_TYPE,
  paymentBankAmount,
  PaymentBankFields,
  paymentMatchError,
  ymd,
} from './PaymentMatchType.utils';

interface MatchablePayment extends PaymentBankFields {
  id: number;
  number: string | null;
  referenceNo: string | null;
}

/** What differs between the two payment documents. */
interface PaymentMatchConfig {
  type: string;
  direction: 'in' | 'out';
  table: string;
  accountColumn: string;
  read: (row: any) => MatchablePayment;
}

const MAX_CANDIDATES = 200;

/**
 * Evenbooks C1: a recorded payment as a match target for a feed line on its own bank account. The match
 * only links the two (the payment has posted already), so it adds no ledger entry. The reference types
 * are the ones the engine links payments with, so its delete guards and the A1 void guard see the match.
 */
abstract class PaymentMatchType
  extends GetMatchedTransactionsByType
  implements OnModuleInit
{
  protected abstract readonly config: PaymentMatchConfig;

  constructor(
    private readonly paymentModel: TenantModelProxy<any>,
    private readonly accountModel: TenantModelProxy<typeof Account>,
    private readonly matchedModel: TenantModelProxy<
      typeof MatchedBankTransaction
    >,
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
    private readonly common: BankFeedCommonService,
  ) {
    super();
    this.matchedBankTransactionModel = matchedModel;
  }

  onModuleInit() {
    MatchTransactionsTypesRegistry.getInstance().register(
      this.config.type,
      this,
    );
  }

  /** Live, unmatched payments of one bank account, the nearest to `aroundDate` first. */
  public async getMatchedTransactions(
    filter: Partial<GetMatchedTransactionsFilter> & {
      accountId?: number;
      aroundDate?: Date | string;
    },
  ): Promise<any> {
    if (!filter.accountId) return [];
    const account = await this.accountModel()
      .query()
      .findById(filter.accountId);
    if (!account || account.slug === UNDEPOSITED_FUNDS_SLUG) return [];

    const { table, accountColumn } = this.config;
    const rows = await this.livePayments()
      .where(`${table}.${accountColumn}`, filter.accountId)
      .onBuild((q: any) => {
        if (filter.aroundDate) {
          // `??`, so the name goes through the tenant connection's identifier mapping.
          q.orderByRaw('ABS(DATEDIFF(??, ?))', [
            `${table}.payment_date`,
            ymd(filter.aroundDate),
          ]);
        }
      })
      .orderBy(`${table}.id`, 'desc')
      .limit(MAX_CANDIDATES);
    const home = await this.common.baseCurrency();
    return rows
      .map((row: any) => this.toPojo(this.config.read(row), account, home))
      .filter(Boolean);
  }

  /**
   * Validation lookup: the payment when it can be matched, null when it is missing, voided, held in
   * Undeposited Funds or part of a bank deposit (the engine refuses null). Inside the match transaction
   * the payment row is locked, so it cannot be edited or voided before the link is written.
   */
  public async getMatchedTransaction(
    transactionId: number,
    trx?: Knex.Transaction,
  ): Promise<MatchedTransactionPOJO> {
    const payment = await this.findLive(transactionId, trx);
    if (!payment) return null as any;
    if (await this.isMatched(transactionId, trx)) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED);
    }
    const account = await this.accountModel()
      .query(trx)
      .findById(payment.accountId);
    if (!account || account.slug === UNDEPOSITED_FUNDS_SLUG) return null as any;
    return this.toPojo(
      payment,
      account,
      await this.common.baseCurrency(),
    ) as any;
  }

  /** Number shown for a payment that is matched already ("Payment PMT-12"). */
  public async matchedNumber(transactionId: number): Promise<string | null> {
    const row = await this.paymentModel().query().findById(transactionId);
    return row ? this.numberOf(this.config.read(row)) : null;
  }

  /** Links the payment, re-checking it and the feed lines under row locks. Posts nothing. */
  public async createMatchedTransaction(
    uncategorizedTransactionIds: Array<number>,
    dto: IMatchTransactionDTO,
    trx?: Knex.Transaction,
  ) {
    const payment = await this.findLive(dto.referenceId, trx);
    if (!payment) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH);
    }
    const lines = await this.uncategorizedModel()
      .query(trx)
      .whereIn('id', uncategorizedTransactionIds)
      .forUpdate();
    const code = paymentMatchError(
      { accountId: payment.accountId, direction: this.config.direction },
      await this.isMatched(dto.referenceId, trx),
      lines.length === uncategorizedTransactionIds.length
        ? lines
        : [{ accountId: -1, amount: 0 }],
    );
    if (code) throw bankFeedError(code);
    // The canonical type, whatever spelling the request used: the delete and void guards look it up.
    await super.createMatchedTransaction(
      uncategorizedTransactionIds,
      { ...dto, referenceType: this.config.type },
      trx,
    );
  }

  /** Payments that are not voided, not matched and not part of a live bank deposit. */
  private livePayments(): any {
    const { type, table } = this.config;
    return this.paymentModel()
      .query()
      .where(`${table}.amount`, '>', 0)
      .whereNotExists((q: any) =>
        q
          .from('matched_bank_transactions')
          .where('matched_bank_transactions.reference_type', type)
          .whereColumn('matched_bank_transactions.reference_id', `${table}.id`),
      )
      .whereNotExists((q: any) =>
        q
          .from('ob_document_voids')
          .where('ob_document_voids.document_type', type)
          .whereColumn('ob_document_voids.document_id', `${table}.id`),
      )
      .onBuild((q: any) => {
        if (type !== PAYMENT_RECEIVED_MATCH_TYPE) return;
        q.whereNotExists((d: any) =>
          d
            .from('ob_bank_deposit_lines')
            .where('ob_bank_deposit_lines.type', 'payment_received')
            .whereNotNull('ob_bank_deposit_lines.active_source_key')
            .whereColumn('ob_bank_deposit_lines.source_id', `${table}.id`),
        );
      });
  }

  /** One payment, locked when a transaction is given; null when voided or in a live bank deposit. */
  private async findLive(
    id: number,
    trx?: Knex.Transaction,
  ): Promise<MatchablePayment | null> {
    const { type, table } = this.config;
    const query = this.paymentModel().query(trx).findById(id);
    if (trx) query.forUpdate();
    const row: any = await query;
    if (!row) return null;
    const live = await this.paymentModel()
      .query(trx)
      .findById(id)
      .where(`${table}.amount`, '>', 0)
      .whereNotExists((q: any) =>
        q
          .from('ob_document_voids')
          .where({ document_type: type, document_id: id }),
      )
      .onBuild((q: any) => {
        if (type !== PAYMENT_RECEIVED_MATCH_TYPE) return;
        q.whereNotExists((d: any) =>
          d
            .from('ob_bank_deposit_lines')
            .where({ type: 'payment_received', source_id: id })
            .whereNotNull('active_source_key'),
        );
      });
    return live ? this.config.read(row) : null;
  }

  private async isMatched(id: number, trx?: Knex.Transaction) {
    const row = await this.matchedModel()
      .query(trx)
      .where('referenceType', this.config.type)
      .where('referenceId', id)
      .first();
    return !!row;
  }

  private numberOf = (p: MatchablePayment) =>
    p.number || p.referenceNo || `#${p.id}`;

  private toPojo(payment: MatchablePayment, account: Account, home: string) {
    const amount = paymentBankAmount(payment, account.currencyCode, home);
    if (amount === null) return null;
    const date = ymd(payment.date);
    return {
      amount,
      amountFormatted: amount.toFixed(2),
      date,
      dateFormatted: date,
      referenceNo: payment.referenceNo ?? '',
      transactionNo: this.numberOf(payment),
      transactionId: payment.id,
      transactionType: this.config.type,
      transactionNormal: this.config.direction === 'in' ? 'debit' : 'credit',
    };
  }
}

/** Bill payments: money out of the account they were paid from. */
@Injectable()
export class BillPaymentMatchType extends PaymentMatchType {
  protected readonly config: PaymentMatchConfig = {
    type: BILL_PAYMENT_MATCH_TYPE,
    direction: 'out',
    table: 'bills_payments',
    accountColumn: 'payment_account_id',
    read: (p: BillPayment) => ({
      id: p.id,
      amount: p.amount,
      currencyCode: p.currencyCode,
      exchangeRate: p.exchangeRate,
      accountId: p.paymentAccountId,
      date: p.paymentDate,
      number: p.paymentNumber || null,
      referenceNo: p.reference || null,
    }),
  };

  constructor(
    @Inject(BillPayment.name) payments: TenantModelProxy<typeof BillPayment>,
    @Inject(Account.name) accounts: TenantModelProxy<typeof Account>,
    @Inject(MatchedBankTransaction.name)
    matched: TenantModelProxy<typeof MatchedBankTransaction>,
    @Inject(UncategorizedBankTransaction.name)
    lines: TenantModelProxy<typeof UncategorizedBankTransaction>,
    common: BankFeedCommonService,
  ) {
    super(payments, accounts, matched, lines, common);
  }
}

/** Customer payments deposited straight to a bank account: money in. */
@Injectable()
export class PaymentReceivedMatchType extends PaymentMatchType {
  protected readonly config: PaymentMatchConfig = {
    type: PAYMENT_RECEIVED_MATCH_TYPE,
    direction: 'in',
    table: 'payment_receives',
    accountColumn: 'deposit_account_id',
    read: (p: PaymentReceived) => ({
      id: p.id,
      amount: p.amount,
      currencyCode: p.currencyCode,
      exchangeRate: p.exchangeRate,
      accountId: p.depositAccountId,
      date: p.paymentDate,
      number: p.paymentReceiveNo || null,
      referenceNo: p.referenceNo || null,
    }),
  };

  constructor(
    @Inject(PaymentReceived.name)
    payments: TenantModelProxy<typeof PaymentReceived>,
    @Inject(Account.name) accounts: TenantModelProxy<typeof Account>,
    @Inject(MatchedBankTransaction.name)
    matched: TenantModelProxy<typeof MatchedBankTransaction>,
    @Inject(UncategorizedBankTransaction.name)
    lines: TenantModelProxy<typeof UncategorizedBankTransaction>,
    common: BankFeedCommonService,
  ) {
    super(payments, accounts, matched, lines, common);
  }
}
