import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ManualJournalsApplication } from '@/modules/ManualJournals/ManualJournalsApplication.service';
import {
  CreateManualJournalDto,
  EditManualJournalDto,
} from '@/modules/ManualJournals/dtos/ManualJournal.dto';
import { ExternalIdsService } from '../Integrations/ExternalIds.service';
import { toEditDto as validateDto } from '../Integrations/IntegrationsUpsert.service';
import { runGated } from '../Integrations/UpsertGate';
import { migrationSource, withFullNames } from './QboImport.service';
import {
  OPENING_BALANCE_EQUITY_SLUG,
  OpeningAccount,
  OpeningLineInput,
  OpeningPlanError,
  isReceivableOrPayable,
  planOpeningBalance,
} from './OpeningBalances.utils';
import { OpeningBalancesDto } from './dtos/Migration.dto';
import { parseConversionDate, parseMoneyToCents } from './qbo/QboValues';

import {
  OPENING_JOURNAL_EXTERNAL_ID,
  OPENING_JOURNAL_NUMBER,
} from './Migration.constants';

export { OPENING_JOURNAL_EXTERNAL_ID, OPENING_JOURNAL_NUMBER };

const toCents = (value: unknown) => {
  if (value === undefined || value === null || value === '') return 0;
  const cents = parseMoneyToCents(value as any);
  return cents === null ? 0 : cents;
};
const amount = (cents: number) => Math.round(cents) / 100;

/**
 * Evenbooks M2: opening-balance wizard. Posts balance-sheet balances as of the conversion date in one
 * journal against Opening Balance Equity, without double counting the imported open invoices and bills.
 * See docs/evenbooks/design/m1-csv-import.md.
 */
@Injectable()
export class OpeningBalancesService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly externalIds: ExternalIdsService,
    private readonly manualJournals: ManualJournalsApplication,
    @Optional() private readonly cls?: ClsService,
  ) {}

  private db() {
    return this.tenantKnex();
  }

  private async linkedIds(
    source: string,
    entityType: string,
  ): Promise<number[]> {
    const rows = await this.db()('obExternalIds')
      .where({ source, entityType })
      .whereNotNull('entityId')
      .select('entityId', 'externalId');
    return rows
      .filter(
        (r: any) =>
          entityType !== 'manual_journal' ||
          r.externalId === OPENING_JOURNAL_EXTERNAL_ID,
      )
      .map((r: any) => r.entityId);
  }

  /** Ledger rows dated on or before the conversion date that are not this migration's own. */
  private async conflicts(date: string, source: string, journalId?: number) {
    const invoiceIds = await this.linkedIds(source, 'invoice');
    const billIds = await this.linkedIds(source, 'bill');
    const q = this.db()('accountsTransactions').where('date', '<=', date);
    const exclude = (type: string, ids: number[]) => {
      if (ids.length)
        q.whereNot((b) =>
          b.where('referenceType', type).whereIn('referenceId', ids),
        );
    };
    exclude('SaleInvoice', invoiceIds);
    exclude('Bill', billIds);
    exclude('Journal', journalId ? [journalId] : []);
    const rows = await q
      .select('referenceType', 'referenceId', 'date')
      .orderBy('date', 'asc');
    const transactions = new Set(
      rows.map((r: any) => `${r.referenceType}:${r.referenceId}`),
    );
    return {
      count: transactions.size,
      earliestDate: rows.length ? String(rows[0].date).slice(0, 10) : null,
      types: [...new Set(rows.map((r: any) => r.referenceType))],
    };
  }

  /** debit - credit per account as of the date (excluding one journal). */
  private async balances(
    accountIds: number[],
    date: string,
    excludeJournalId?: number,
  ) {
    if (!accountIds.length) return new Map<number, number>();
    const q = this.db()('accountsTransactions')
      .whereIn('accountId', accountIds)
      .where('date', '<=', date)
      .groupBy('accountId')
      .select('accountId')
      .sum({ debit: 'debit', credit: 'credit' });
    if (excludeJournalId) {
      q.whereNot((b) =>
        b
          .where('referenceType', 'Journal')
          .where('referenceId', excludeJournalId),
      );
    }
    const rows = await q;
    return new Map<number, number>(
      rows.map((r: any) => [
        r.accountId,
        toCents(Number(r.debit || 0)) - toCents(Number(r.credit || 0)),
      ]),
    );
  }

  private async resolve(dto: OpeningBalancesDto) {
    const source = migrationSource(dto.source);
    const date = parseConversionDate(dto.conversionDate);
    if (!date) {
      throw new ServiceError(
        'CONVERSION_DATE_INVALID',
        'conversion_date must be a date (YYYY-MM-DD or MM/DD/YYYY).',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    const accounts = withFullNames(
      (await this.db()('accounts').select(
        'id',
        'name',
        'slug',
        'accountType',
        'parentAccountId',
      )) as any[],
      (a) => a.parentAccountId,
    );
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const byName = new Map(accounts.map((a) => [a.fullName.toLowerCase(), a]));
    const obe = accounts.find((a) => a.slug === OPENING_BALANCE_EQUITY_SLUG);
    if (!obe) {
      throw new ServiceError(
        'OPENING_BALANCE_EQUITY_NOT_FOUND',
        'The Opening Balance Equity account is missing.',
      );
    }
    const lookupErrors: OpeningPlanError[] = [];
    const lines: OpeningLineInput[] = [];
    (dto.lines || []).forEach((l, index) => {
      const account = l.accountId
        ? byId.get(Number(l.accountId))
        : l.accountName
          ? byName.get(String(l.accountName).trim().toLowerCase())
          : undefined;
      if (!account) {
        lookupErrors.push({
          code: 'ACCOUNT_NOT_FOUND',
          message: `Account ${l.accountId ?? `"${l.accountName ?? ''}"`} was not found.`,
          line: index,
        });
        return;
      }
      lines.push({
        account: account as OpeningAccount,
        debitCents: toCents(l.debit),
        creditCents: toCents(l.credit),
      });
    });

    const journalId = (await this.linkedIds(source, 'manual_journal'))[0];
    const arAp = lines
      .filter((l) => isReceivableOrPayable(l.account.accountType))
      .map((l) => l.account.id);
    const ledgerBalances = await this.balances(arAp, date);
    const plan = planOpeningBalance({
      lines,
      obeAccount: obe as OpeningAccount,
      ledgerBalances,
      force: dto.force,
    });
    plan.errors.unshift(...lookupErrors);
    const obeBefore = -(
      (await this.balances([obe.id], date, journalId)).get(obe.id) ?? 0
    );
    const conflicts = await this.conflicts(date, source, journalId);
    const name = (id: number) => byId.get(id)?.fullName;
    return {
      source,
      date,
      obe,
      journalId,
      plan,
      conflicts,
      response: {
        conversionDate: date,
        source,
        journalId: journalId ?? null,
        tbMode: plan.tbMode,
        lines: plan.journalLines.map((l) => ({
          accountId: l.accountId,
          accountName: name(l.accountId),
          debit: amount(l.debitCents),
          credit: amount(l.creditCents),
        })),
        totalDebit: amount(
          plan.journalLines.reduce((s, l) => s + l.debitCents, 0),
        ),
        totalCredit: amount(
          plan.journalLines.reduce((s, l) => s + l.creditCents, 0),
        ),
        openingBalanceEquity: amount(plan.obeCreditCents),
        expectedOpeningBalanceEquityBalance: amount(
          obeBefore + plan.obeCreditCents,
        ),
        skipped: plan.skipped.map((s) => ({
          accountId: s.accountId,
          accountName: name(s.accountId),
          provided: amount(s.providedCents),
          imported: amount(s.ledgerCents),
        })),
        conflicts,
        errors: plan.errors,
        warnings: plan.warnings,
      },
    };
  }

  async dryRun(dto: OpeningBalancesDto) {
    const { response } = await this.resolve(dto);
    return response;
  }

  async post(dto: OpeningBalancesDto) {
    const { source, date, journalId, plan, conflicts, response } =
      await this.resolve(dto);
    if (plan.errors.length) {
      throw new ServiceError(
        'OPENING_BALANCES_INVALID',
        plan.errors.map((e) => e.message).join(' '),
        response,
      );
    }
    if (conflicts.count && !dto.force) {
      throw new ServiceError(
        'CONVERSION_DATE_AFTER_TRANSACTIONS',
        `${conflicts.count} transaction(s) are dated on or before ${date} (earliest ${conflicts.earliestDate}). Opening balances as of ${date} would count them twice. Pick an earlier conversion date, or send force: true.`,
        response,
        HttpStatus.CONFLICT,
      );
    }
    const body = {
      date,
      journalNumber: OPENING_JOURNAL_NUMBER,
      reference: 'QuickBooks conversion',
      description: `Opening balances as of ${date} (QuickBooks Online conversion)`,
      publish: true,
      entries: plan.journalLines.map((l, i) => ({
        index: i + 1,
        accountId: l.accountId,
        debit: amount(l.debitCents),
        credit: amount(l.creditCents),
        note: 'Opening balance',
      })),
    };
    const result = await this.externalIds.upsert(
      {
        entityType: 'manual_journal',
        source,
        externalId: OPENING_JOURNAL_EXTERNAL_ID,
      },
      {
        create: async () => {
          const journal: any = await this.manualJournals.createManualJournal(
            await validateDto(CreateManualJournalDto, body),
          );
          return Number(journal?.id ?? journal);
        },
        edit: async (id) =>
          this.manualJournals.editManualJournal(
            id,
            await validateDto(EditManualJournalDto, body),
          ),
      },
      (work) => runGated(this.cls?.get<string>('organizationId'), work),
    );
    return {
      ...response,
      posted: true,
      created: result.created,
      journalId: result.id,
      previousJournalId: journalId ?? null,
    };
  }
}
