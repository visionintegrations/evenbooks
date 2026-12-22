import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { I18nService } from 'nestjs-i18n';
import { getReconciliationTransactionTypeLabel } from '@/modules/BankingReconciliation/reconciliation-localization';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { BankReconciliation } from '@/modules/BankingReconciliation/models/BankReconciliation';
import { BankReconciliationTransaction } from '@/modules/BankingReconciliation/models/BankReconciliationTransaction';
import { BankReconciliationStatus } from '@/modules/BankingReconciliation/types/BankingReconciliation.types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { BankFeedCommonService } from './BankFeedCommon.service';
import { BankFeedPostingService } from './BankFeedPosting.service';
import { BANK_FEED_POSTING_REFERENCE } from './posting.utils';
import {
  draftTotalsAfter,
  hiddenVoidedRefs,
  movementMilli,
  refOf,
} from './reconcile.utils';
import { ObBankFeedPosting } from './models/ObBankFeedPosting.model';
import { ObBankDeposit } from '@/modules/ob/BankDeposits/models/ObBankDeposit.model';
import { BANK_DEPOSIT_REFERENCE } from '@/modules/ob/BankDeposits/BankDeposits.utils';
import { ObCreditCardCredit } from '@/modules/ob/CreditCardCredits/models/ObCreditCardCredit.model';
import { CREDIT_CARD_CREDIT_REFERENCE } from '@/modules/ob/CreditCardCredits/CreditCardCredits.utils';
import { fromMilli, toMilli } from './money';
import { ReconcileAdjustmentDto } from './dtos/BankFeed.dto';

const ymd = (d: any) =>
  d instanceof Date ? moment(d).format('YYYY-MM-DD') : String(d).slice(0, 10);

const keyOf = (t: {
  referenceType: string;
  referenceId: number;
  index?: number | null;
}) => `${t.referenceType}:${t.referenceId}:${Number(t.index ?? 0)}`;

/** Ledger rows the reconcile screen reads (the engine excludes cash-basis-only rows). */
const generalBasis = (q: any) =>
  q.where((b: any) => b.whereNull('basis').orWhere('basis', '!=', 'cash'));

/**
 * Evenbooks C1 additions to the engine reconciliation: service charge / interest earned postings
 * (balanced, auto-ticked in the draft) and the reconciliation report.
 */
@Injectable()
export class ReconcileExtrasService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly i18n: I18nService,
    private readonly common: BankFeedCommonService,
    private readonly postings: BankFeedPostingService,
    @Inject(BankReconciliation.name)
    private readonly reconciliationModel: TenantModelProxy<
      typeof BankReconciliation
    >,
    @Inject(BankReconciliationTransaction.name)
    private readonly linkModel: TenantModelProxy<
      typeof BankReconciliationTransaction
    >,
    @Inject(AccountTransaction.name)
    private readonly ledgerModel: TenantModelProxy<typeof AccountTransaction>,
    @Inject(ObBankFeedPosting.name)
    private readonly postingModel: TenantModelProxy<typeof ObBankFeedPosting>,
    @Inject(ObBankDeposit.name)
    private readonly depositModel: TenantModelProxy<typeof ObBankDeposit>,
    @Inject(ObCreditCardCredit.name)
    private readonly cardCreditModel: TenantModelProxy<
      typeof ObCreditCardCredit
    >,
  ) {}

  /** `${referenceType}:${id}` of the voided Evenbooks documents among the given ledger rows. */
  private async voidedRefs(rows: AccountTransaction[]) {
    const idsOf = (type: string) => [
      ...new Set(
        rows
          .filter((r) => r.referenceType === type)
          .map((r) => Number(r.referenceId)),
      ),
    ];
    const postingIds = idsOf(BANK_FEED_POSTING_REFERENCE);
    const depositIds = idsOf(BANK_DEPOSIT_REFERENCE);
    const voided = new Set<string>();
    if (postingIds.length) {
      const list = await this.postingModel()
        .query()
        .whereIn('id', postingIds)
        .whereNotNull('voidedAt');
      list.forEach((p) => voided.add(`${BANK_FEED_POSTING_REFERENCE}:${p.id}`));
    }
    if (depositIds.length) {
      const list = await this.depositModel()
        .query()
        .whereIn('id', depositIds)
        .whereNotNull('voidedAt');
      list.forEach((d) => voided.add(`${BANK_DEPOSIT_REFERENCE}:${d.id}`));
    }
    const cardCreditIds = idsOf(CREDIT_CARD_CREDIT_REFERENCE);
    if (cardCreditIds.length) {
      const list = await this.cardCreditModel()
        .query()
        .whereIn('id', cardCreditIds)
        .whereNotNull('voidedAt');
      list.forEach((c) =>
        voided.add(`${CREDIT_CARD_CREDIT_REFERENCE}:${c.id}`),
      );
    }
    return voided;
  }

  /**
   * Service charge: Dr expense / Cr account. Interest earned: Dr account / Cr income. The account is a
   * bank account or a credit card (a charge then adds to the amount owed). Both dated within the
   * statement period and ticked as cleared in the in-progress reconciliation.
   */
  public addAdjustments(reconciliationId: number, dto: ReconcileAdjustmentDto) {
    return this.uow.withTransaction(async (trx) => {
      const rec = await this.reconciliationModel()
        .query(trx)
        .findById(reconciliationId)
        .forUpdate();
      if (!rec || rec.status !== BankReconciliationStatus.InProgress) {
        throw bankFeedError(BankFeedError.BANK_FEED_RECONCILIATION_NOT_FOUND);
      }
      const date = ymd(dto.date);
      const charge = toMilli(dto.serviceCharge);
      const interest = toMilli(dto.interestEarned);
      if (
        (charge <= 0 && interest <= 0) ||
        charge < 0 ||
        interest < 0 ||
        (charge > 0 && !dto.serviceChargeAccountId) ||
        (interest > 0 && !dto.interestAccountId) ||
        date < ymd(rec.startDate) ||
        date > ymd(rec.endDate)
      ) {
        throw bankFeedError(BankFeedError.BANK_FEED_ADJUSTMENT_INVALID, {
          startDate: ymd(rec.startDate),
          endDate: ymd(rec.endDate),
        });
      }
      const bank = await this.common.getFeedAccount(rec.accountId, trx);
      const tags = {
        classId: dto.classId ?? null,
        locationId: dto.locationId ?? null,
      };
      await this.common.trackingFor(tags.classId, tags.locationId);
      const created = [];
      const parts: Array<
        ['service_charge' | 'interest_earned', number, number]
      > = [];
      if (charge > 0)
        parts.push(['service_charge', charge, dto.serviceChargeAccountId!]);
      if (interest > 0)
        parts.push(['interest_earned', interest, dto.interestAccountId!]);
      for (const [kind, amountMilli, accountId] of parts) {
        await this.common.getCategoryAccounts([accountId], bank.id, trx);
        const posting = await this.postings.post(
          {
            kind,
            bankAccountId: bank.id,
            direction: kind === 'service_charge' ? 'out' : 'in',
            date,
            amountMilli,
            lines: [
              {
                accountId,
                amountMilli,
                description:
                  kind === 'service_charge'
                    ? 'Service charge'
                    : 'Interest earned',
                ...tags,
              },
            ],
            memo:
              kind === 'service_charge' ? 'Service charge' : 'Interest earned',
            reconciliationId: rec.id,
          },
          trx,
        );
        created.push(posting);
      }
      const draft = [...(rec.draftTransactions || [])];
      for (const p of created) {
        draft.push({
          referenceType: BANK_FEED_POSTING_REFERENCE,
          referenceId: p.id,
          index: 1,
        });
      }
      // The new ticks move the stored cleared balance and difference, by the same rule as undo.
      const ticked = created.length
        ? await generalBasis(
            this.ledgerModel()
              .query(trx)
              .where('accountId', rec.accountId)
              .where('referenceType', BANK_FEED_POSTING_REFERENCE)
              .whereIn(
                'referenceId',
                created.map((p) => p.id),
              )
              .where('index', 1),
          )
        : [];
      const delta = ticked.reduce(
        (a: number, r: AccountTransaction) =>
          a + movementMilli(bank.accountType, r),
        0,
      );
      await this.reconciliationModel()
        .query(trx)
        .findById(rec.id)
        .patch({
          draftTransactions: draft,
          ...draftTotalsAfter(rec, delta),
        } as any);
      return {
        reconciliationId: rec.id,
        postings: created.map((p) => ({
          id: p.id,
          kind: p.kind,
          amount: Number(p.amount),
          date: ymd(p.date),
        })),
      };
    });
  }

  /**
   * Reconciliation report (QuickBooks layout): summary, cleared payments and deposits, uncleared
   * items as of the statement date and after it. Amounts in base currency.
   * Balances and signed amounts follow the statement. `paymentsCleared` are the credit lines (payments of a
   * bank account, charges of a card) and `depositsCleared` the debit lines (deposits, or payments and
   * credits of a card); both totals are positive.
   */
  public async report(reconciliationId: number) {
    const rec = await this.reconciliationModel()
      .query()
      .findById(reconciliationId)
      .withGraphFetched('account');
    if (!rec)
      throw bankFeedError(BankFeedError.BANK_FEED_RECONCILIATION_NOT_FOUND);
    const endDate = ymd(rec.endDate);
    const accountType = rec.account.accountType;
    const movement = (r: AccountTransaction) => movementMilli(accountType, r);

    // Cleared = the links of a finished reconciliation, or the draft ticks of one in progress.
    let clearedKeys: Set<string>;
    if (rec.status === BankReconciliationStatus.Reconciled) {
      const links = await this.linkModel()
        .query()
        .where('reconciliationId', rec.id);
      clearedKeys = new Set(
        links.map((l) =>
          keyOf({
            referenceType: l.referenceType,
            referenceId: l.referenceId,
            index: l.transactionIndex,
          }),
        ),
      );
    } else {
      clearedKeys = new Set(
        (rec.draftTransactions || []).map((k: any) => keyOf(k)),
      );
    }
    const allLinks = await this.linkModel()
      .query()
      .where('accountId', rec.accountId)
      .whereNot('reconciliationId', rec.id);
    const reconciledElsewhere = new Set(
      allLinks.map((l) =>
        keyOf({
          referenceType: l.referenceType,
          referenceId: l.referenceId,
          index: l.transactionIndex,
        }),
      ),
    );

    const rows = await this.ledgerModel()
      .query()
      .where('accountId', rec.accountId)
      .modify(generalBasis)
      .orderBy('date')
      .orderBy('id');
    const view = (r: AccountTransaction) => ({
      date: ymd(r.date),
      referenceType: r.referenceType,
      referenceId: r.referenceId,
      index: r.index,
      transactionType: r.transactionType ?? r.referenceType,
      // The reconcile screen's label (e.g. "Payment received" rather than "PaymentReceive").
      transactionTypeLabel: getReconciliationTransactionTypeLabel(
        this.i18n,
        r.referenceType,
        r.transactionType ?? null,
      ),
      referenceNo: r.referenceNumber ?? r.transactionNumber ?? null,
      note: r.note ?? null,
      amount: fromMilli(movement(r)),
    });
    // Rows before the account's first reconciliation are its opening balance, not uncleared items.
    const first = await this.reconciliationModel()
      .query()
      .where('accountId', rec.accountId)
      .whereNot('status', BankReconciliationStatus.Voided)
      .orderBy('startDate', 'asc')
      .first();
    const firstStart = ymd(first?.startDate ?? rec.startDate);
    const cleared = rows.filter((r) => clearedKeys.has(keyOf(r as any)));
    // Voided documents (original + same-date reversal, net zero) are not uncleared items, unless a
    // row of theirs is cleared or reconciled (then both stay so the totals tie out).
    const hidden = hiddenVoidedRefs(
      rows as any[],
      await this.voidedRefs(rows),
      (r) => clearedKeys.has(keyOf(r)) || reconciledElsewhere.has(keyOf(r)),
    );
    const open = rows.filter(
      (r) =>
        ymd(r.date) >= firstStart &&
        !clearedKeys.has(keyOf(r as any)) &&
        !reconciledElsewhere.has(keyOf(r as any)) &&
        !hidden.has(refOf(r as any)),
    );
    const sum = (list: AccountTransaction[]) =>
      list.reduce((a, r) => a + movement(r), 0);
    const payments = cleared.filter(
      (r) => toMilli(r.credit) > toMilli(r.debit),
    );
    const deposits = cleared.filter(
      (r) => toMilli(r.debit) > toMilli(r.credit),
    );
    const registerAtEnd = sum(rows.filter((r) => ymd(r.date) <= endDate));
    const beginning = toMilli(rec.beginningBalance);
    const clearedBalance = beginning + sum(cleared);
    const unclearedAsOf = open.filter((r) => ymd(r.date) <= endDate);
    const unclearedAfter = open.filter((r) => ymd(r.date) > endDate);
    return {
      reconciliation: {
        id: rec.id,
        accountId: rec.accountId,
        accountName: rec.account.name ?? null,
        accountType,
        status: rec.status,
        startDate: ymd(rec.startDate),
        endDate,
        reconciledAt: rec.reconciledAt,
      },
      summary: {
        beginningBalance: fromMilli(beginning),
        paymentsCleared: {
          count: payments.length,
          total: fromMilli(Math.abs(sum(payments))),
        },
        depositsCleared: {
          count: deposits.length,
          total: fromMilli(Math.abs(sum(deposits))),
        },
        clearedBalance: fromMilli(clearedBalance),
        statementEndingBalance:
          rec.endingBalance == null
            ? null
            : fromMilli(toMilli(rec.endingBalance)),
        difference:
          rec.endingBalance == null
            ? null
            : fromMilli(toMilli(rec.endingBalance) - clearedBalance),
        registerBalanceAsOfStatementDate: fromMilli(registerAtEnd),
        unclearedAsOfStatementDate: {
          count: unclearedAsOf.length,
          total: fromMilli(sum(unclearedAsOf)),
        },
        unclearedAfterStatementDate: {
          count: unclearedAfter.length,
          total: fromMilli(sum(unclearedAfter)),
        },
      },
      details: {
        paymentsCleared: payments.map(view),
        depositsCleared: deposits.map(view),
        unclearedAsOfStatementDate: unclearedAsOf.map(view),
        unclearedAfterStatementDate: unclearedAfter.map(view),
      },
    };
  }
}
