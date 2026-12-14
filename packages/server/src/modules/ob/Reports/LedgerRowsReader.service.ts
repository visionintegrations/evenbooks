import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import * as moment from 'moment';
import { chunk } from 'lodash';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Expense } from '@/modules/Expenses/models/Expense.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { monthFromName } from '../YearEnd/FiscalYear';
import { ReportDimensionFilter } from '../Dimensions/dimensions.utils';
import { withReportDimensionFilter } from '../Dimensions/reportDimensionScope';
import { assignRowContacts } from './lineContacts';
import { Milli, ZERO, normalAmount, toMilli } from './money';
import { AccountInfo, Basis, ContactKind, LedgerRow } from './report.types';
import { TransactionLine, txnKey } from './transactionReport';

export interface LedgerFilter {
  fromDate?: string;
  toDate?: string;
  basis: Basis;
  /** Restrict to these accounts (null = all). */
  accountIds?: number[] | null;
  transactionTypes?: string[];
  /** Evenbooks M7.2: only lines tagged with these projects (0 = no project). */
  projectIds?: number[];
  dimension: ReportDimensionFilter | null;
}

const toDateString = (value: unknown): string =>
  value instanceof Date || typeof value === 'number'
    ? moment(value).format('YYYY-MM-DD')
    : String(value ?? '').slice(0, 10);

const ID_CHUNK = 1000;

const LEDGER_COLUMNS = [
  'id',
  'date',
  'accountId',
  'referenceType',
  'referenceId',
  'transactionType',
  'transactionNumber',
  'referenceNumber',
  'note',
  'debit',
  'credit',
  'contactId',
  'index',
  'projectId',
];

/**
 * Evenbooks C3: reads ledger lines for the new reports with the same filters
 * the engine statements use (date range, basis, Class/Location), and adds the
 * transaction-level contact (see docs/evenbooks/design/c3-reports.md).
 */
@Injectable()
export class LedgerRowsReader {
  constructor(
    @Inject(AccountTransaction.name)
    private readonly ledgerModel: TenantModelProxy<typeof AccountTransaction>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
    @Inject(Expense.name)
    private readonly expenseModel: TenantModelProxy<typeof Expense>,
    private readonly tenancyContext: TenancyContext,
  ) {}

  /** The company's fiscal year start month, 1-12 (B4 setting; January when unset). */
  public async fiscalStartMonth(): Promise<number> {
    const metadata = await this.tenancyContext.getTenantMetadata();
    return monthFromName(metadata?.fiscalYear);
  }

  public async accounts(): Promise<Map<number, AccountInfo>> {
    const accounts = await this.accountModel().query();
    return new Map(
      accounts.map((a) => [
        a.id,
        {
          id: a.id,
          name: a.name,
          code: a.code ?? null,
          accountType: a.accountType,
          normal: a.accountNormal,
          parentAccountId: a.parentAccountId ?? null,
          active: Boolean(a.active),
          slug: a.slug ?? null,
        },
      ]),
    );
  }

  /** The ids plus every sub-account below them. */
  public static withSubaccounts(
    accounts: Map<number, AccountInfo>,
    ids: number[],
  ): number[] {
    const out = new Set(ids);
    let grew = true;
    while (grew) {
      grew = false;
      accounts.forEach((a) => {
        if (a.parentAccountId && out.has(a.parentAccountId) && !out.has(a.id)) {
          out.add(a.id);
          grew = true;
        }
      });
    }
    return [...out];
  }

  /** The ledger query for `filter` (date range, basis, accounts, types); no columns chosen. */
  private ledgerQuery(filter: LedgerFilter) {
    return this.ledgerModel()
      .query()
      .modify('filterDateRange', filter.fromDate ?? null, filter.toDate ?? null)
      .modify('filterByBasis', filter.basis)
      .onBuild((q) => {
        if (filter.accountIds) q.whereIn('accountId', filter.accountIds);
        if (filter.transactionTypes?.length) {
          q.whereIn('referenceType', filter.transactionTypes);
        }
        if (filter.projectIds?.length) {
          const ids = filter.projectIds.filter((id) => id > 0);
          const none = filter.projectIds.includes(0);
          q.where((w) => {
            if (ids.length) w.whereIn('projectId', ids);
            if (none) w.orWhereNull('projectId');
          });
        }
      });
  }

  public async read(filter: LedgerFilter): Promise<LedgerRow[]> {
    if (filter.accountIds && filter.accountIds.length === 0) return [];
    const raw = await withReportDimensionFilter(
      filter.dimension,
      async () => await this.ledgerQuery(filter).select(...LEDGER_COLUMNS),
    );
    return this.toLedgerRows(raw as any[]);
  }

  /**
   * The first `limit` lines in report order (date, type, transaction, line
   * index, id) and the count of every matching line. The limit runs in the
   * database (`limit + 1` rows tell whether more exist; only then a COUNT
   * runs), and contacts are looked up for the returned lines only.
   */
  public async readFirst(
    filter: LedgerFilter,
    limit: number,
  ): Promise<{ rows: LedgerRow[]; total: number }> {
    if (filter.accountIds && filter.accountIds.length === 0) {
      return { rows: [], total: 0 };
    }
    const raw = (await withReportDimensionFilter(
      filter.dimension,
      async () =>
        await this.ledgerQuery(filter)
          .select(...LEDGER_COLUMNS)
          .orderBy([
            { column: 'date', order: 'asc' },
            { column: 'referenceType', order: 'asc' },
            { column: 'referenceId', order: 'asc' },
            { column: 'index', order: 'asc' },
            { column: 'id', order: 'asc' },
          ])
          .limit(limit + 1),
    )) as any[];
    let total = raw.length;
    if (raw.length > limit) {
      const counted = (await withReportDimensionFilter(
        filter.dimension,
        async () => await this.ledgerQuery(filter).count('id as count'),
      )) as any[];
      total = Number(counted[0]?.count ?? raw.length);
    }
    const rows = await this.toLedgerRows(raw.slice(0, limit));
    return { rows, total };
  }

  /**
   * Evenbooks M7.4d: lines for the report builder, in report order. `apply`
   * adds the builder's compiled (parameterised) conditions to the Knex query;
   * at most `limit` lines are returned (`overflow` tells whether more exist)
   * and the query is cancelled after `timeoutMs`.
   */
  public async readForBuilder(
    filter: LedgerFilter,
    apply: (qb: Knex.QueryBuilder) => void,
    opts: { limit: number; timeoutMs: number },
  ): Promise<{ rows: LedgerRow[]; overflow: boolean }> {
    if (filter.accountIds && filter.accountIds.length === 0) {
      return { rows: [], overflow: false };
    }
    const raw = (await this.ledgerQuery(filter)
      .onBuildKnex((kq: Knex.QueryBuilder) => apply(kq))
      .select(...LEDGER_COLUMNS)
      .orderBy([
        { column: 'date', order: 'asc' },
        { column: 'referenceType', order: 'asc' },
        { column: 'referenceId', order: 'asc' },
        { column: 'index', order: 'asc' },
        { column: 'id', order: 'asc' },
      ])
      .limit(opts.limit + 1)
      .timeout(opts.timeoutMs, { cancel: true })) as any[];
    const overflow = raw.length > opts.limit;
    const rows = await this.toLedgerRows(
      overflow ? raw.slice(0, opts.limit) : raw,
    );
    return { rows, overflow };
  }

  /** The accounts with at least one matching line (keeps empty beginning-balance sections out). */
  public async accountIdsWithLines(filter: LedgerFilter): Promise<Set<number>> {
    if (filter.accountIds && filter.accountIds.length === 0) return new Set();
    const raw = (await withReportDimensionFilter(
      filter.dimension,
      async () => await this.ledgerQuery(filter).distinct('accountId'),
    )) as any[];
    return new Set(raw.map((r) => r.accountId));
  }

  private async toLedgerRows(raw: any[]): Promise<LedgerRow[]> {
    const rows: LedgerRow[] = raw.map((r) => ({
      id: r.id,
      date: toDateString(r.date),
      accountId: r.accountId,
      referenceType: r.referenceType,
      referenceId: r.referenceId,
      transactionType: r.transactionType ?? null,
      transactionNumber: r.transactionNumber ?? null,
      referenceNumber: r.referenceNumber ?? null,
      note: r.note ?? null,
      debit: toMilli(r.debit),
      credit: toMilli(r.credit),
      contactId: r.contactId ?? null,
      contactName: null,
      contactKind: null,
      index: r.index ?? null,
      projectId: r.projectId ?? null,
    }));
    await this.attachTransactionContacts(rows);
    return rows;
  }

  /** Normal-signed balances of the given accounts before `beforeDate`. */
  public async openingBalances(
    accounts: Map<number, AccountInfo>,
    accountIds: number[],
    beforeDate: string,
    basis: Basis,
    dimension: ReportDimensionFilter | null,
  ): Promise<Map<number, Milli>> {
    const out = new Map<number, Milli>();
    if (!accountIds.length) return out;
    const before = moment(beforeDate).subtract(1, 'day').format('YYYY-MM-DD');
    const sums = (await withReportDimensionFilter(
      dimension,
      async () =>
        await this.ledgerModel()
          .query()
          .modify('filterDateRange', null, before)
          .modify('filterByBasis', basis)
          .whereIn('accountId', accountIds)
          .modify('sumationCreditDebit'),
    )) as any[];
    accountIds.forEach((id) => out.set(id, ZERO));
    sums.forEach((s) => {
      const account = accounts.get(s.accountId);
      if (!account) return;
      out.set(
        s.accountId,
        normalAmount(toMilli(s.debit), toMilli(s.credit), account.normal),
      );
    });
    return out;
  }

  /** Every line of the transactions in `rows` (unfiltered), for the Split column. */
  public async transactionLines(
    rows: LedgerRow[],
    basis: Basis,
  ): Promise<Map<string, TransactionLine[]>> {
    const out = new Map<string, TransactionLine[]>();
    for (const [type, ids] of this.refsByType(rows)) {
      for (const part of chunk(ids, ID_CHUNK)) {
        const lines = (await withReportDimensionFilter(
          null,
          async () =>
            await this.ledgerModel()
              .query()
              .select('id', 'accountId', 'referenceId', 'debit', 'credit')
              .where('referenceType', type)
              .whereIn('referenceId', part)
              .modify('filterByBasis', basis),
        )) as any[];
        lines.forEach((l) => {
          const key = txnKey(type, l.referenceId);
          const list = out.get(key) ?? [];
          list.push({
            id: l.id,
            accountId: l.accountId,
            debit: toMilli(l.debit),
            credit: toMilli(l.credit),
          });
          out.set(key, list);
        });
      }
    }
    return out;
  }

  private refsByType(rows: LedgerRow[]): Map<string, number[]> {
    const byType = new Map<string, Set<number>>();
    rows.forEach((r) => {
      const set = byType.get(r.referenceType) ?? new Set<number>();
      set.add(r.referenceId);
      byType.set(r.referenceType, set);
    });
    return new Map([...byType].map(([t, s]) => [t, [...s]]));
  }

  /**
   * Sets each row's contact: the line's own contact, else its transaction's
   * contact (the first contact on any line of the transaction, else the expense
   * payee). Ignores the dimension filter (the A/R line need not carry a line's
   * class).
   */
  private async attachTransactionContacts(rows: LedgerRow[]) {
    if (!rows.length) return;
    const contactByTxn = new Map<string, number>();

    for (const [type, ids] of this.refsByType(rows)) {
      for (const part of chunk(ids, ID_CHUNK)) {
        const found = (await withReportDimensionFilter(
          null,
          async () =>
            await this.ledgerModel()
              .query()
              .select('referenceId')
              .min('contactId as contactId')
              .where('referenceType', type)
              .whereIn('referenceId', part)
              .whereNotNull('contactId')
              .groupBy('referenceId'),
        )) as any[];
        found.forEach((f) =>
          contactByTxn.set(txnKey(type, f.referenceId), f.contactId),
        );
      }
    }
    const expenseIds = [
      ...new Set(
        rows
          .filter(
            (r) =>
              r.referenceType === 'Expense' &&
              !contactByTxn.has(txnKey('Expense', r.referenceId)),
          )
          .map((r) => r.referenceId),
      ),
    ];
    for (const part of chunk(expenseIds, ID_CHUNK)) {
      const expenses = await this.expenseModel()
        .query()
        .select('id', 'payeeId')
        .whereIn('id', part);
      expenses.forEach((e) => {
        if (e.payeeId) contactByTxn.set(txnKey('Expense', e.id), e.payeeId);
      });
    }
    const contactIds = [
      ...new Set([
        ...contactByTxn.values(),
        ...rows.map((r) => r.contactId).filter((id): id is number => !!id),
      ]),
    ];
    const contacts = new Map<
      number,
      { name: string; kind: ContactKind | null }
    >();
    for (const part of chunk(contactIds, ID_CHUNK)) {
      const list = await this.contactModel()
        .query()
        .select('id', 'displayName', 'contactService')
        .whereIn('id', part);
      list.forEach((c) =>
        contacts.set(c.id, {
          name: c.displayName,
          kind:
            c.contactService === 'customer' || c.contactService === 'vendor'
              ? c.contactService
              : null,
        }),
      );
    }
    assignRowContacts(rows, contactByTxn, contacts, txnKey);
  }

  /** Contact names and phones (Collections report). */
  public async contacts(ids: number[]) {
    const out = new Map<number, { name: string; phone: string | null }>();
    for (const part of chunk([...new Set(ids)], ID_CHUNK)) {
      const list = await this.contactModel()
        .query()
        .select('id', 'displayName', 'workPhone', 'personalPhone')
        .whereIn('id', part);
      list.forEach((c) =>
        out.set(c.id, {
          name: c.displayName,
          phone: c.workPhone || c.personalPhone || null,
        }),
      );
    }
    return out;
  }
}
