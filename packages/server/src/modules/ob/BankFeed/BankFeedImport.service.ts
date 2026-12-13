import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { randomUUID } from 'crypto';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { CreateUncategorizedTransactionService } from '@/modules/BankingCategorize/commands/CreateUncategorizedTransaction.service';
import { RecognizeTranasctionsService } from '@/modules/BankingTranasctionsRegonize/commands/RecognizeTranasctions.service';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { BankFeedCommonService } from './BankFeedCommon.service';
import { BankFeedProviderRegistry } from './providers/BankFeedProviderRegistry';
import { ParsedStatement } from './providers/BankFeedProvider';
import { assignDedupeKeys } from './parsers/dedupe';
import { fromMilli } from './money';
import { ObBankFeedImport } from './models/ObBankFeedImport.model';
import { ObBankFeedLine } from './models/ObBankFeedLine.model';
import { BankFeedRulesApplier } from './BankFeedRulesApplier.service';
import { ImportStatementDto } from './dtos/BankFeed.dto';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

const isDuplicateKey = (e: any) =>
  (e?.nativeError?.code || e?.code) === 'ER_DUP_ENTRY';

const clip = (s: string | null | undefined, n: number) =>
  s ? s.slice(0, n) : (s ?? null);

/** Evenbooks C1: bank-statement file imports with de-dup per bank account. */
@Injectable()
export class BankFeedImportService {
  private readonly logger = new Logger(BankFeedImportService.name);

  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly common: BankFeedCommonService,
    private readonly providers: BankFeedProviderRegistry,
    private readonly createUncategorized: CreateUncategorizedTransactionService,
    private readonly recognize: RecognizeTranasctionsService,
    private readonly rulesApplier: BankFeedRulesApplier,
    @Inject(ObBankFeedImport.name)
    private readonly importModel: TenantModelProxy<typeof ObBankFeedImport>,
    @Inject(ObBankFeedLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObBankFeedLine>,
  ) {}

  private parse(dto: ImportStatementDto): ParsedStatement {
    const content = dto.content ?? '';
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      throw bankFeedError(BankFeedError.BANK_FEED_FILE_TOO_LARGE);
    }
    if (!content.trim())
      throw bankFeedError(BankFeedError.BANK_FEED_FILE_EMPTY);
    return this.providers.file().parse({
      content,
      fileName: dto.fileName,
      format: dto.format,
      csv: dto.csv,
    });
  }

  /** Parses the file and flags rows already imported. Writes nothing. */
  public async preview(dto: ImportStatementDto) {
    const account = await this.common.getFeedAccount(dto.accountId);
    const parsed = this.parse(dto);
    const rows = assignDedupeKeys(parsed.rows);
    const existing = await this.existingKeys(
      account.id,
      rows.map((r) => r.dedupeKey),
    );
    return {
      format: parsed.format,
      columns: parsed.columns ?? [],
      sample: parsed.sample ?? [],
      needsMapping: parsed.needsMapping ?? false,
      statementBalance:
        parsed.ledgerBalanceMilli === null ||
        parsed.ledgerBalanceMilli === undefined
          ? null
          : fromMilli(parsed.ledgerBalanceMilli),
      statementBalanceDate: parsed.ledgerBalanceDate ?? null,
      warnings: parsed.warnings ?? [],
      total: rows.length,
      duplicates: rows.filter((r) => existing.has(r.dedupeKey)).length,
      rows: rows.map((r) => ({
        date: r.date,
        description: r.description,
        payee: r.payee ?? null,
        referenceNo: r.referenceNo ?? null,
        amount: fromMilli(r.amountMilli),
        duplicate: existing.has(r.dedupeKey),
      })),
    };
  }

  private async existingKeys(
    accountId: number,
    keys: string[],
    trx?: Knex.Transaction,
  ): Promise<Set<string>> {
    const found = new Set<string>();
    for (let i = 0; i < keys.length; i += 500) {
      const chunk = keys.slice(i, i + 500);
      if (!chunk.length) continue;
      const rows = await this.lineModel()
        .query(trx)
        .where('accountId', accountId)
        .whereIn('dedupeKey', chunk)
        .select('dedupeKey');
      rows.forEach((r) => found.add(r.dedupeKey));
    }
    return found;
  }

  /**
   * Imports the unseen rows as engine uncategorized bank lines (For review). Posts nothing to the
   * ledger. Then runs the engine rule recognition and applies Evenbooks auto-add / exclude rules.
   */
  public async import(dto: ImportStatementDto) {
    const account = await this.common.getFeedAccount(dto.accountId);
    const parsed = this.parse(dto);
    if (parsed.needsMapping) {
      throw bankFeedError(BankFeedError.BANK_FEED_CSV_MAPPING_INVALID, {
        columns: parsed.columns,
      });
    }
    const rows = assignDedupeKeys(parsed.rows);
    const currency = (await this.common.baseCurrency()) || account.currencyCode;
    const batch = `ob-feed-${randomUUID()}`;

    let result: { importId: number; imported: number[]; duplicates: number };
    try {
      result = await this.uow.withTransaction(async (trx) => {
        const existing = await this.existingKeys(
          account.id,
          rows.map((r) => r.dedupeKey),
          trx,
        );
        const fresh = rows.filter((r) => !existing.has(r.dedupeKey));
        const imp = await this.importModel()
          .query(trx)
          .insertAndFetch({
            accountId: account.id,
            provider: 'file',
            format: parsed.format,
            fileName: clip(dto.fileName, 255),
            batch,
            rowsTotal: rows.length,
            rowsImported: fresh.length,
            rowsDuplicate: rows.length - fresh.length,
            statementBalance:
              parsed.ledgerBalanceMilli === null ||
              parsed.ledgerBalanceMilli === undefined
                ? null
                : fromMilli(parsed.ledgerBalanceMilli),
            statementBalanceDate: parsed.ledgerBalanceDate ?? null,
            userId: this.cls.get('userId') ?? null,
            createdAt: moment().format('YYYY-MM-DD HH:mm:ss'),
          } as any);

        const imported: number[] = [];
        for (const row of fresh) {
          const line = await this.createUncategorized.create(
            {
              date: row.date,
              accountId: account.id,
              amount: fromMilli(row.amountMilli),
              currencyCode: currency,
              payee: clip(row.payee, 255) ?? undefined,
              description: clip(row.description, 255) ?? undefined,
              referenceNo: clip(row.referenceNo, 100),
              batch,
            },
            trx,
          );
          await this.lineModel()
            .query(trx)
            .insert({
              uncategorizedTransactionId: line.id,
              accountId: account.id,
              importId: imp.id,
              dedupeKey: row.dedupeKey,
              fitid: clip(row.fitid, 255),
              checkNumber: clip(row.checkNumber, 50),
            } as any);
          imported.push(line.id);
        }
        return {
          importId: imp.id,
          imported,
          duplicates: rows.length - fresh.length,
        };
      });
    } catch (e) {
      if (isDuplicateKey(e)) {
        throw bankFeedError(BankFeedError.BANK_FEED_IMPORT_CONFLICT);
      }
      throw e;
    }

    // Rules: recognition (engine) then Evenbooks auto-add / exclude. A rule failure never undoes the
    // import: the line simply stays in For review.
    let applied = { autoAdded: 0, autoExcluded: 0 };
    if (result.imported.length) {
      try {
        await this.recognize.recognizeTransactions(undefined, {
          batch,
          accountId: account.id,
        } as any);
        applied = await this.rulesApplier.applyAutoRules(result.imported);
      } catch (e) {
        this.logger.warn(`bank rules after import failed: ${e?.message ?? e}`);
      }
    }
    return {
      importId: result.importId,
      format: parsed.format,
      total: rows.length,
      imported: result.imported.length,
      duplicates: result.duplicates,
      autoAdded: applied.autoAdded,
      autoExcluded: applied.autoExcluded,
    };
  }

  public async list(accountId?: number) {
    const rows = await this.importModel()
      .query()
      .onBuild((q) => {
        if (accountId) q.where('accountId', accountId);
      })
      .orderBy('id', 'desc')
      .limit(100);
    return { imports: rows };
  }
}
