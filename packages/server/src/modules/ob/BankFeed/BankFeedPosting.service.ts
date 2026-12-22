import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { Account } from '@/modules/Accounts/models/Account.model';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { BankReconciliationTransaction } from '@/modules/BankingReconciliation/models/BankReconciliationTransaction';
import { UncategorizeBankTransactionService } from '@/modules/BankingCategorize/commands/UncategorizeBankTransaction.service';
import { UnmatchMatchedBankTransaction } from '@/modules/BankingMatching/commands/UnmatchMatchedTransaction.service';
import { MatchBankTransactions } from '@/modules/BankingMatching/commands/MatchTransactions';
import { MatchTransactionEntryDto } from '@/modules/BankingMatching/dtos/MatchBankTransaction.dto';
import { BankReconciliation } from '@/modules/BankingReconciliation/models/BankReconciliation';
import { movementMilli } from './reconcile.utils';
import { BankReconciliationStatus } from '@/modules/BankingReconciliation/types/BankingReconciliation.types';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { events } from '@/common/events/events';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { BankFeedCommonService } from './BankFeedCommon.service';
import { ObBankFeedPosting } from './models/ObBankFeedPosting.model';
import { ObBankFeedPostingLine } from './models/ObBankFeedPostingLine.model';
import {
  BANK_FEED_POSTING_REFERENCE,
  PostingKind,
  ResolvedLine,
  buildPostingEntries,
  classifyFeedLine,
  resolvePostingLines,
  reversePostingEntries,
} from './posting.utils';
import { fromMilli, toMilli } from './money';
import { draftTotalsAfter, untickReference } from './reconcile.utils';
import { AddBankLineDto, TransferBankLineDto } from './dtos/BankFeed.dto';
import { PrimaryDimensionsService } from '../PrimaryDimensions/PrimaryDimensions.service';

const ymd = (d: any) =>
  d instanceof Date ? moment(d).format('YYYY-MM-DD') : String(d).slice(0, 10);

export interface PostingSpec {
  kind: PostingKind;
  bankAccountId: number;
  direction: 'in' | 'out';
  date: string;
  amountMilli: number;
  lines: ResolvedLine[];
  payeeId?: number | null;
  memo?: string | null;
  referenceNo?: string | null;
  uncategorizedTransactionId?: number | null;
  ruleId?: number | null;
  reconciliationId?: number | null;
}

/**
 * Evenbooks C1: posts accepted bank lines (add / split / transfer) and reconcile adjustments as
 * `BankFeedPosting` documents; undo voids them with reversing rows (never deletes ledger rows).
 */
@Injectable()
export class BankFeedPostingService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly common: BankFeedCommonService,
    private readonly uncategorizeService: UncategorizeBankTransactionService,
    private readonly unmatchService: UnmatchMatchedBankTransaction,
    @Inject(ObBankFeedPosting.name)
    private readonly postingModel: TenantModelProxy<typeof ObBankFeedPosting>,
    @Inject(ObBankFeedPostingLine.name)
    private readonly postingLineModel: TenantModelProxy<
      typeof ObBankFeedPostingLine
    >,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(UncategorizedBankTransaction.name)
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
    @Inject(BankReconciliationTransaction.name)
    private readonly reconciledModel: TenantModelProxy<
      typeof BankReconciliationTransaction
    >,
    private readonly matcher: MatchBankTransactions,
    @Inject(BankReconciliation.name)
    private readonly reconciliationModel: TenantModelProxy<
      typeof BankReconciliation
    >,
    @Inject(AccountTransaction.name)
    private readonly ledgerModel: TenantModelProxy<typeof AccountTransaction>,

    private readonly primaryDimensions: PrimaryDimensionsService,
  ) {}

  public async getPosting(id: number, trx?: Knex.Transaction) {
    const posting = await this.postingModel()
      .query(trx)
      .findById(id)
      .withGraphFetched('lines(byIndex)')
      .modifiers({ byIndex: (q) => q.orderBy('index') });
    if (!posting)
      throw bankFeedError(BankFeedError.BANK_FEED_POSTING_NOT_FOUND);
    return posting;
  }

  /** Locks a feed line that must still be in For review. */
  public async lockReviewLine(lineId: number, trx: Knex.Transaction) {
    const line = await this.uncategorizedModel()
      .query(trx)
      .findById(lineId)
      .forUpdate()
      .withGraphFetched('matchedBankTransactions');
    if (!line) throw bankFeedError(BankFeedError.BANK_FEED_LINE_NOT_FOUND);
    if (classifyFeedLine(line as any) !== 'review' || line.pending) {
      throw bankFeedError(BankFeedError.BANK_FEED_LINE_NOT_IN_REVIEW);
    }
    return line;
  }

  /**
   * Match the line to existing records (engine match). The line is locked and must still be in For
   * review: the engine itself never refuses a line that is already categorized, which would count
   * the bank money twice.
   */
  public match(lineId: number, matches: MatchTransactionEntryDto[]) {
    return this.uow.withTransaction(async (trx) => {
      await this.lockReviewLine(lineId, trx);
      await this.matcher.matchTransaction(lineId, matches, trx);
      return { id: lineId, status: 'categorized' as const };
    });
  }

  /** Add (one category) or split, from the bank line's amount, date and account. */
  public add(lineId: number, dto: AddBankLineDto) {
    return this.uow.withTransaction(async (trx) => {
      const line = await this.lockReviewLine(lineId, trx);
      const posting = await this.addInTransaction(line, dto, trx);
      return this.getPosting(posting.id, trx);
    });
  }

  public async addInTransaction(
    line: UncategorizedBankTransaction,
    dto: AddBankLineDto & { ruleId?: number | null },
    trx: Knex.Transaction,
  ) {
    const bank = await this.common.getFeedAccount(line.accountId, trx);
    const amountMilli = Math.abs(toMilli(line.amount));
    const lines = resolvePostingLines(
      { ...dto, lines: dto.lines?.length ? dto.lines : undefined },
      amountMilli,
    );
    await this.common.getCategoryAccounts(
      lines.map((l) => l.accountId),
      bank.id,
      trx,
    );
    const out = toMilli(line.amount) < 0;
    const posting = await this.post(
      {
        kind: out ? 'expense' : 'deposit',
        bankAccountId: bank.id,
        direction: out ? 'out' : 'in',
        date: ymd(line.date),
        amountMilli,
        lines,
        payeeId: dto.payeeId ?? null,
        memo: dto.memo ?? null,
        referenceNo: line.referenceNo || null,
        uncategorizedTransactionId: line.id,
        ruleId: dto.ruleId ?? null,
      },
      trx,
    );
    await this.linkLine(line, posting.id, trx);
    return posting;
  }

  /** Record as transfer: the other account takes the whole amount. */
  public transfer(lineId: number, dto: TransferBankLineDto) {
    return this.uow.withTransaction(async (trx) => {
      const line = await this.lockReviewLine(lineId, trx);
      const posting = await this.transferInTransaction(line, dto, trx);
      return this.getPosting(posting.id, trx);
    });
  }

  public async transferInTransaction(
    line: UncategorizedBankTransaction,
    dto: TransferBankLineDto & { ruleId?: number | null },
    trx: Knex.Transaction,
  ) {
    const bank = await this.common.getFeedAccount(line.accountId, trx);
    const other = await this.common.getTransferAccount(
      dto.accountId,
      bank.id,
      trx,
    );
    const amountMilli = Math.abs(toMilli(line.amount));
    const out = toMilli(line.amount) < 0;
    const posting = await this.post(
      {
        kind: 'transfer',
        bankAccountId: bank.id,
        direction: out ? 'out' : 'in',
        date: ymd(line.date),
        amountMilli,
        lines: [
          {
            accountId: other.id,
            amountMilli,
            description: null,
            classId: null,
            locationId: null,
          },
        ],
        memo: dto.memo ?? null,
        referenceNo: line.referenceNo || null,
        uncategorizedTransactionId: line.id,
        ruleId: dto.ruleId ?? null,
      },
      trx,
    );
    await this.linkLine(line, posting.id, trx);
    return posting;
  }

  /** Writes the document and its balanced GL rows. */
  public async post(spec: PostingSpec, trx: Knex.Transaction) {
    await this.lockingGuard.transactionsLockingGuard(
      spec.date,
      TransactionsLockingGroup.Financial,
    );
    const currencyCode = await this.common.baseCurrency();
    const posting = await this.postingModel()
      .query(trx)
      .insertGraphAndFetch({
        kind: spec.kind,
        bankAccountId: spec.bankAccountId,
        direction: spec.direction,
        date: spec.date,
        amount: fromMilli(spec.amountMilli),
        payeeId: spec.payeeId ?? null,
        memo: spec.memo ?? null,
        referenceNo: spec.referenceNo ?? null,
        uncategorizedTransactionId: spec.uncategorizedTransactionId ?? null,
        ruleId: spec.ruleId ?? null,
        reconciliationId: spec.reconciliationId ?? null,
        currencyCode,
        userId: this.cls.get('userId') ?? null,
        lines: spec.lines.map((l, i) => ({
          index: i + 1,
          accountId: l.accountId,
          amount: fromMilli(l.amountMilli),
          description: l.description ?? null,
          classId: l.classId ?? null,
          locationId: l.locationId ?? null,
        })),
      } as any);
    await this.ledgerStorage.commit(
      new Ledger(
        await this.withBranch(
          await this.entriesFor(posting as ObBankFeedPosting, trx),
          trx,
        ),
      ),
      trx,
    );
    return posting as ObBankFeedPosting;
  }

  /** Branches on: the GL rows take the primary branch (a void mirrors what it reverses). */
  private withBranch(entries: ILedgerEntry[], trx: Knex.Transaction) {
    return this.primaryDimensions.fillLedgerEntries(entries, trx);
  }

  private async entriesFor(
    posting: ObBankFeedPosting,
    trx: Knex.Transaction,
    strict = true,
  ) {
    const lines = [...(posting.lines || [])].sort((a, b) => a.index - b.index);
    const accounts = await this.accountModel()
      .query(trx)
      .whereIn('id', [
        ...new Set([posting.bankAccountId, ...lines.map((l) => l.accountId)]),
      ]);
    const normals = Object.fromEntries(
      accounts.map((a) => [a.id, a.accountNormal]),
    );
    const rows = [];
    for (const l of lines) {
      rows.push({
        index: l.index,
        accountId: l.accountId,
        amount: l.amount,
        description: l.description,
        trackingCategories: await this.common.trackingFor(
          l.classId,
          l.locationId,
          { strict },
        ),
      });
    }
    return buildPostingEntries(
      {
        id: posting.id,
        bankAccountId: posting.bankAccountId,
        direction: posting.direction,
        date: ymd(posting.date),
        amount: posting.amount,
        currencyCode: posting.currencyCode,
        payeeId: posting.payeeId,
        referenceNo: posting.referenceNo,
        memo: posting.memo,
        userId: posting.userId,
      },
      rows,
      normals,
    );
  }

  /** Marks the engine line as categorized by the posting and keeps the account's review counter right. */
  private async linkLine(
    line: UncategorizedBankTransaction,
    postingId: number,
    trx: Knex.Transaction,
  ) {
    await this.uncategorizedModel()
      .query(trx)
      .findById(line.id)
      .patch({
        categorized: true,
        categorizeRefType: BANK_FEED_POSTING_REFERENCE,
        categorizeRefId: postingId,
      } as any);
    if (!line.pending) {
      await this.accountModel()
        .query(trx)
        .findById(line.accountId)
        .decrement('uncategorizedTransactions', 1);
    }
  }

  /**
   * Void: reversing GL rows on the original date (originals kept). Refused while the posting's rows
   * belong to a completed reconciliation. Ticks in an in-progress reconcile draft are removed (as in
   * QuickBooks, an undone transaction drops off the reconcile screen) and its cleared balance follows.
   */
  public async voidInTransaction(
    postingId: number,
    reason: string,
    trx: Knex.Transaction,
  ) {
    const posting = await this.postingModel()
      .query(trx)
      .findById(postingId)
      .forUpdate()
      .withGraphFetched('lines');
    if (!posting)
      throw bankFeedError(BankFeedError.BANK_FEED_POSTING_NOT_FOUND);
    if (posting.voidedAt) return posting;
    const reconciled = await this.reconciledModel()
      .query(trx)
      .where('referenceType', BANK_FEED_POSTING_REFERENCE)
      .where('referenceId', postingId)
      .first();
    if (reconciled) {
      throw bankFeedError(BankFeedError.BANK_FEED_POSTING_RECONCILED, {
        reconciliationId: reconciled.reconciliationId,
      });
    }
    await this.lockingGuard.transactionsLockingGuard(
      ymd(posting.date),
      TransactionsLockingGroup.Financial,
    );
    await this.untickFromDrafts(posting, trx);
    const entries = await this.withBranch(
      await this.entriesFor(posting, trx, false),
      trx,
    );
    await this.ledgerStorage.commit(
      new Ledger(reversePostingEntries(entries)),
      trx,
    );
    await this.postingModel()
      .query(trx)
      .findById(postingId)
      .patch({
        voidedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        voidedBy: this.cls.get('userId') ?? null,
        voidReason: reason,
      } as any);
    return posting;
  }

  /** Removes the posting's ticks from in-progress reconcile drafts of the accounts it touches. */
  private async untickFromDrafts(
    posting: ObBankFeedPosting,
    trx: Knex.Transaction,
  ) {
    const accountIds = [
      ...new Set([
        posting.bankAccountId,
        ...(posting.lines || []).map((l) => l.accountId),
      ]),
    ];
    const drafts = await this.reconciliationModel()
      .query(trx)
      .whereIn('accountId', accountIds)
      .where('status', BankReconciliationStatus.InProgress)
      .forUpdate()
      .withGraphFetched('account');
    for (const rec of drafts) {
      const { kept, removed } = untickReference(
        rec.draftTransactions,
        BANK_FEED_POSTING_REFERENCE,
        posting.id,
      );
      if (!removed.length) continue;
      const removedIndexes = new Set(removed.map((k) => Number(k.index ?? 0)));
      const rows = await this.ledgerModel()
        .query(trx)
        .where('accountId', rec.accountId)
        .where('referenceType', BANK_FEED_POSTING_REFERENCE)
        .where('referenceId', posting.id);
      const delta = rows
        .filter((r) => removedIndexes.has(Number(r.index ?? 0)))
        .filter((r: any) => r.basis !== 'cash')
        .reduce((a, r) => a + movementMilli(rec.account.accountType, r), 0);
      await this.reconciliationModel()
        .query(trx)
        .findById(rec.id)
        .patch({
          draftTransactions: kept,
          ...draftTotalsAfter(rec, -delta),
        } as any);
    }
  }

  /**
   * Undo from Categorized / Excluded (QuickBooks "Undo"): void the posting (via the engine's
   * uncategorize, whose event an Evenbooks subscriber handles), unmatch, or un-exclude. The line is
   * read and locked inside the same transaction as the change.
   */
  public undo(lineId: number) {
    return this.uow.withTransaction(async (trx) => {
      const line = await this.uncategorizedModel()
        .query(trx)
        .findById(lineId)
        .forUpdate()
        .withGraphFetched('matchedBankTransactions');
      if (!line) throw bankFeedError(BankFeedError.BANK_FEED_LINE_NOT_FOUND);
      const status = classifyFeedLine(line as any);
      if (status === 'review') {
        throw bankFeedError(BankFeedError.BANK_FEED_NOTHING_TO_UNDO);
      }
      if (status === 'excluded') {
        await this.eventEmitter.emitAsync(
          events.bankTransactions.onUnexcluding,
          {
            uncategorizedTransactionId: lineId,
            trx,
          },
        );
        await this.uncategorizedModel()
          .query(trx)
          .findById(lineId)
          .patch({ excludedAt: null } as any);
        await this.eventEmitter.emitAsync(
          events.bankTransactions.onUnexcluded,
          {
            uncategorizedTransactionId: lineId,
            trx,
          },
        );
      } else if (line.categorized) {
        await this.uncategorizeService.uncategorize(lineId, trx);
      } else {
        await this.unmatchService.unmatchMatchedTransaction(lineId, trx);
      }
      return { id: lineId, status: 'review' };
    });
  }

  /** Excludes a line inside the caller's transaction (used by rules that exclude). */
  public async excludeInTransaction(
    line: UncategorizedBankTransaction,
    trx: Knex.Transaction,
  ) {
    await this.eventEmitter.emitAsync(events.bankTransactions.onExcluding, {
      uncategorizedTransactionId: line.id,
      uncategorizedTransaction: line,
      trx,
    });
    await this.uncategorizedModel()
      .query(trx)
      .findById(line.id)
      .patch({ excludedAt: new Date() } as any);
    await this.eventEmitter.emitAsync(events.bankTransactions.onExcluded, {
      uncategorizedTransactionId: line.id,
      uncategorizedTransaction: line,
      trx,
    });
  }
}
