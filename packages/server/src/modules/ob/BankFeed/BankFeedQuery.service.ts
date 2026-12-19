import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Account } from '@/modules/Accounts/models/Account.model';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import { GetMatchedTransactions } from '@/modules/BankingMatching/queries/GetMatchedTransactions.service';
import { RecognizedBankTransaction } from '@/modules/BankingTranasctionsRegonize/models/RecognizedBankTransaction';
import { BankRule } from '@/modules/BankRules/models/BankRule';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { FEED_ACCOUNT_TYPES } from './BankFeedCommon.service';
import { BankFeedRulesApplier } from './BankFeedRulesApplier.service';
import { BankDepositMatchType } from './BankDepositMatchType.service';
import { CreditCardCreditMatchType } from './CreditCardCreditMatchType.service';
import {
  BillPaymentMatchType,
  PaymentReceivedMatchType,
} from './PaymentMatchType.service';
import {
  matchCreatedPayments,
  MatchRow,
  paymentApplications,
} from './undoReversal.utils';
import { ObBankFeedImport } from './models/ObBankFeedImport.model';
import { ObBankFeedLine } from './models/ObBankFeedLine.model';
import { ObBankFeedPosting } from './models/ObBankFeedPosting.model';
import { BANK_FEED_POSTING_REFERENCE, classifyFeedLine } from './posting.utils';
import { toMilli } from './money';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import { matchDocumentLabel } from './reconcile.utils';

const matchKey = (m: MatchRow) => `${m.referenceType}:${m.referenceId}`;

const ymd = (d: any) =>
  d instanceof Date ? moment(d).format('YYYY-MM-DD') : String(d).slice(0, 10);

/** Evenbooks C1: read model for the Banking page (account cards and the three tabs). */
@Injectable()
export class BankFeedQueryService {
  constructor(
    private readonly rules: BankFeedRulesApplier,
    private readonly getMatched: GetMatchedTransactions,
    private readonly depositMatches: BankDepositMatchType,
    private readonly cardCreditMatches: CreditCardCreditMatchType,
    private readonly billPaymentMatches: BillPaymentMatchType,
    private readonly paymentMatches: PaymentReceivedMatchType,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(UncategorizedBankTransaction.name)
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
    @Inject(MatchedBankTransaction.name)
    private readonly matchedModel: TenantModelProxy<
      typeof MatchedBankTransaction
    >,
    @Inject(RecognizedBankTransaction.name)
    private readonly recognizedModel: TenantModelProxy<
      typeof RecognizedBankTransaction
    >,
    @Inject(BankRule.name)
    private readonly ruleModel: TenantModelProxy<typeof BankRule>,
    @Inject(ObBankFeedImport.name)
    private readonly importModel: TenantModelProxy<typeof ObBankFeedImport>,
    @Inject(ObBankFeedLine.name)
    private readonly feedLineModel: TenantModelProxy<typeof ObBankFeedLine>,
    @Inject(ObBankFeedPosting.name)
    private readonly postingModel: TenantModelProxy<typeof ObBankFeedPosting>,
  ) {}

  /** Account cards: books balance, last statement balance, to-review count, last update. */
  public async accounts() {
    const accounts = await this.accountModel()
      .query()
      .whereIn('accountType', FEED_ACCOUNT_TYPES)
      .where('active', true)
      .orderBy('name');
    const counts = await this.uncategorizedModel()
      .query()
      .modify('notExcluded')
      .modify('notCategorized')
      .whereNotExists(
        this.matchedModel()
          .query()
          .whereColumn(
            'matched_bank_transactions.uncategorizedTransactionId',
            'uncategorized_cashflow_transactions.id',
          ),
      )
      .where((q) => q.whereNull('pending').orWhere('pending', false))
      .groupBy('accountId')
      .select('accountId')
      .count('id as n');
    const reviewBy = new Map(
      (counts as any[]).map((c) => [Number(c.accountId), Number(c.n)]),
    );
    const out = [];
    for (const a of accounts) {
      const last = await this.importModel()
        .query()
        .where('accountId', a.id)
        .orderBy('id', 'desc')
        .first();
      const lastBal = await this.importModel()
        .query()
        .where('accountId', a.id)
        .whereNotNull('statementBalance')
        .orderBy('statementBalanceDate', 'desc')
        .orderBy('id', 'desc')
        .first();
      out.push({
        id: a.id,
        name: a.name,
        code: a.code,
        accountType: a.accountType,
        currencyCode: a.currencyCode,
        booksBalance: Number(a.amount ?? 0),
        bankBalance:
          lastBal?.statementBalance != null
            ? Number(lastBal.statementBalance)
            : a.bankBalance != null && a.isFeedsActive
              ? Number(a.bankBalance)
              : null,
        bankBalanceDate: lastBal?.statementBalanceDate
          ? ymd(lastBal.statementBalanceDate)
          : null,
        toReview: reviewBy.get(a.id) ?? 0,
        lastImportAt: last?.createdAt ?? null,
        isFeedsActive: !!a.isFeedsActive,
      });
    }
    return { accounts: out };
  }

  /** Lines of one account in a tab, newest first, with the rule suggestion or the result. */
  public async transactions(
    accountId: number,
    status: 'review' | 'categorized' | 'excluded' = 'review',
  ) {
    const lines = await this.uncategorizedModel()
      .query()
      .where('accountId', accountId)
      .where((q) => q.whereNull('pending').orWhere('pending', false))
      .withGraphFetched('matchedBankTransactions')
      .orderBy('date', 'desc')
      .orderBy('id', 'desc')
      .limit(2000);
    const rows = lines.filter((l) => classifyFeedLine(l as any) === status);
    const ids = rows.map((r) => r.id);

    const feedLines = ids.length
      ? await this.feedLineModel()
          .query()
          .whereIn('uncategorizedTransactionId', ids)
      : [];
    const feedBy = new Map(
      feedLines.map((f) => [f.uncategorizedTransactionId, f]),
    );

    const postingIds = rows
      .filter((r) => r.categorizeRefType === BANK_FEED_POSTING_REFERENCE)
      .map((r) => r.categorizeRefId);
    const postings = postingIds.length
      ? await this.postingModel()
          .query()
          .whereIn('id', postingIds)
          .withGraphFetched('lines(byIndex)')
          .modifiers({ byIndex: (q) => q.orderBy('index') })
      : [];
    const postingBy = new Map(postings.map((p) => [p.id, p]));

    const recIds = rows.map((r) => r.recognizedTransactionId).filter(Boolean);
    const recs = recIds.length
      ? await this.recognizedModel().query().whereIn('id', recIds)
      : [];
    const recBy = new Map(recs.map((r) => [r.id, r]));
    const ruleIds = [
      ...new Set([
        ...recs.map((r) => r.bankRuleId),
        ...postings.map((p) => p.ruleId).filter(Boolean),
      ]),
    ];
    const rules = ruleIds.length
      ? await this.ruleModel()
          .query()
          .whereIn('id', ruleIds as number[])
      : [];
    const ruleName = new Map(rules.map((r) => [r.id, r.name]));
    const accountIds = new Set<number>();
    postings.forEach((p) =>
      p.lines?.forEach((l) => accountIds.add(l.accountId)),
    );
    recs.forEach(
      (r) => r.assignedAccountId && accountIds.add(r.assignedAccountId),
    );
    const accounts = accountIds.size
      ? await this.accountModel()
          .query()
          .whereIn('id', [...accountIds])
      : [];
    const accountName = new Map(accounts.map((a) => [a.id, a.name]));

    const out = [];
    for (const r of rows) {
      const amount = Number(r.amount);
      const base = {
        id: r.id,
        date: ymd(r.date),
        description: r.description ?? '',
        payee: r.payee ?? null,
        referenceNo: r.referenceNo ?? null,
        amount,
        spent: amount < 0 ? -amount : 0,
        received: amount > 0 ? amount : 0,
        checkNumber: feedBy.get(r.id)?.checkNumber ?? null,
        imported: feedBy.has(r.id),
        status,
      };
      if (status === 'review') {
        const rec = r.recognizedTransactionId
          ? recBy.get(r.recognizedTransactionId)
          : null;
        const suggestion = rec ? await this.rules.suggestionFor(r) : null;
        out.push({
          ...base,
          suggestion: suggestion
            ? {
                ...suggestion,
                ruleName: ruleName.get(suggestion.ruleId) ?? null,
                accountName:
                  'accountId' in suggestion && suggestion.accountId
                    ? (accountName.get(suggestion.accountId) ?? null)
                    : null,
              }
            : null,
        });
      } else if (status === 'categorized') {
        const posting =
          r.categorizeRefType === BANK_FEED_POSTING_REFERENCE
            ? postingBy.get(r.categorizeRefId)
            : null;
        const matches = (r as any).matchedBankTransactions || [];
        const created = await this.createdPaymentKeys(matches);
        out.push({
          ...base,
          result: posting
            ? {
                type: 'posting',
                postingId: posting.id,
                kind: posting.kind,
                payeeId: posting.payeeId ?? null,
                memo: posting.memo ?? null,
                ruleName: posting.ruleId
                  ? (ruleName.get(posting.ruleId) ?? null)
                  : null,
                lines: (posting.lines || []).map((l) => ({
                  accountId: l.accountId,
                  accountName: accountName.get(l.accountId) ?? null,
                  amount: Number(l.amount),
                  classId: l.classId ?? null,
                  locationId: l.locationId ?? null,
                  description: l.description ?? null,
                })),
              }
            : matches.length
              ? {
                  type: 'match',
                  matches: await Promise.all(
                    matches.map(async (m: any) => ({
                      referenceType: m.referenceType,
                      referenceId: m.referenceId,
                      label: created.has(matchKey(m))
                        ? null
                        : await this.matchLabel(m),
                    })),
                  ),
                }
              : {
                  type: 'engine',
                  referenceType: r.categorizeRefType,
                  referenceId: r.categorizeRefId,
                },
        });
      } else {
        out.push({ ...base, excludedAt: r.excludedAt });
      }
    }
    return { transactions: out };
  }

  /** Payments the engine created for a matched invoice or bill: side effects, shown without a label. */
  private async createdPaymentKeys(matches: MatchRow[]): Promise<Set<string>> {
    if (matches.length < 2) return new Set();
    const applications = await paymentApplications(
      matches,
      this.matchedModel().knex(),
    );
    return new Set(matchCreatedPayments(matches, applications).map(matchKey));
  }

  /**
   * "Invoice INV-2001" for a matched record of a registered match type. Records the engine creates
   * as a side effect (the payment of a matched invoice) have no label, so the screen shows the
   * document the user picked.
   */
  private async matchLabel(m: { referenceType: string; referenceId: number }) {
    let service: any = null;
    try {
      service = MatchTransactionsTypesRegistry.getInstance().get(
        m.referenceType,
      );
    } catch {
      service = null;
    }
    if (!service) return null;
    try {
      if (service.matchedNumber) {
        return matchDocumentLabel(
          m.referenceType,
          await service.matchedNumber(m.referenceId),
        );
      }
      const pojo: any = await service.getMatchedTransaction(m.referenceId);
      return matchDocumentLabel(
        m.referenceType,
        pojo?.transactionNo || pojo?.referenceNo || null,
      );
    } catch {
      return matchDocumentLabel(m.referenceType, null);
    }
  }

  /**
   * Match candidates: the engine's (invoices, bills, expenses, journals, cashflow) plus the Evenbooks
   * ones recorded on the line's own account. Money in: deposits, card credits and customer payments;
   * money out: bill payments.
   */
  public async matches(lineId: number) {
    const line = await this.uncategorizedModel().query().findById(lineId);
    if (!line) throw bankFeedError(BankFeedError.BANK_FEED_LINE_NOT_FOUND);
    const engine = await this.getMatched.getMatchedTransactions(
      [lineId],
      {} as any,
    );
    const near = { accountId: line.accountId, aroundDate: line.date };
    const recorded =
      toMilli(line.amount) > 0
        ? [
            ...(await this.depositMatches.getMatchedTransactions({
              accountId: line.accountId,
            })),
            ...(await this.cardCreditMatches.getMatchedTransactions({
              accountId: line.accountId,
            })),
            ...(await this.paymentMatches.getMatchedTransactions(near)),
          ]
        : await this.billPaymentMatches.getMatchedTransactions(near);
    const amount = Number(line.amount);
    const date = ymd(line.date);
    // Candidate amounts are unsigned; a money-out line is negative.
    const perfect = recorded.filter(
      (d: any) =>
        toMilli(d.amount) === Math.abs(toMilli(amount)) && d.date === date,
    );
    const possible = recorded.filter((d: any) => !perfect.includes(d));
    return {
      totalPending: amount,
      perfectMatches: [...perfect, ...(engine.perfectMatches || [])],
      possibleMatches: [...(engine.possibleMatches || []), ...possible],
    };
  }
}
