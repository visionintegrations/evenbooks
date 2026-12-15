import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Bill } from '@/modules/Bills/models/Bill';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { VendorCredit } from '@/modules/VendorCredit/models/VendorCredit';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { buildOpenRowsReversal } from '@/modules/ob/Void/LedgerReversal';
import { ObFxRevaluation } from './models/ObFxRevaluation.model';
import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import {
  findGainLossAccount,
  requireGainLossAccountId,
} from './fx-gain-loss-account';
import {
  centsToNumber,
  normalizeRateInput,
  toCents,
  toUnits,
} from './fx-money';
import { toIsoDate } from './fx-dates';
import {
  REVALUATION_REVERSAL_TYPE,
  REVALUATION_TYPE,
  REVALUATION_TYPES,
  RevaluationItem,
  RevaluationLine,
  accountItem,
  buildRevaluationEntries,
  creditItem,
  documentItem,
  ledgerImbalance,
  revalueItems,
  serializeNotRevalued,
  reverseRevaluationEntries,
  serializeLine,
  totalAdjustment,
} from './fx-revaluation';
import { ratesList, realizedGainLoss, unrealizedGainLoss } from './fx-reports';
import { fxError } from './fx.errors';

export const FX_REVALUATION_ERRORS = {
  NOT_FOUND: 'FX_REVALUATION_NOT_FOUND',
  ALREADY_VOIDED: 'FX_REVALUATION_ALREADY_VOIDED',
  NOTHING_TO_POST: 'FX_REVALUATION_NOTHING_TO_POST',
  INVALID_DATE: 'FX_REVALUATION_INVALID_DATE',
  UNBALANCED: 'FX_REVALUATION_UNBALANCED',
  INVALID_DATE_RANGE: 'FX_REVALUATION_INVALID_DATE_RANGE',
  INVALID_CURRENCY_CODE: 'FX_REVALUATION_INVALID_CURRENCY_CODE',
  RATE_UNUSED: 'FX_REVALUATION_RATE_UNUSED',
  ALREADY_POSTED: 'FX_REVALUATION_ALREADY_POSTED',
} as const;

const revalError = (
  type: keyof typeof FX_REVALUATION_ERRORS,
  message: string,
  payload?: unknown,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
) => new ServiceError(FX_REVALUATION_ERRORS[type], message, payload, status);

const FOREIGN_ACCOUNT_TYPES = ['bank', 'cash', 'credit-card'];

/**
 * Source documents that post exactly one row (their foreign amount x rate) to
 * a bank/cash/card account. `exact`: the row's home amount is not amount x
 * rate (a foreign bank deposit sums its items at their own rates but stores
 * the deposit rate), so the document's foreign amount is taken as is.
 */
const BANK_ROW_SOURCES: Record<
  string,
  { table: string; amount: string; account: string; exact?: boolean }
> = {
  PaymentReceive: {
    table: 'payment_receives',
    amount: 'amount',
    account: 'deposit_account_id',
  },
  BillPayment: {
    table: 'bills_payments',
    amount: 'amount',
    account: 'payment_account_id',
  },
  CashflowTransaction: {
    table: 'cashflow_transactions',
    amount: 'amount',
    account: 'cashflow_account_id',
  },
  Expense: {
    table: 'expenses_transactions',
    amount: 'total_amount',
    account: 'payment_account_id',
  },
  // Slice 3: total = the deposit's foreign total (items + lines - cash back).
  BankDeposit: {
    table: 'ob_bank_deposits',
    amount: 'total',
    account: 'deposit_account_id',
    exact: true,
  },
};
const LOCK_GROUP = TransactionsLockingGroup.Financial;

const parseJson = <T>(text: unknown, fallback: T): T => {
  try {
    return text ? (JSON.parse(String(text)) as T) : fallback;
  } catch {
    return fallback;
  }
};

const isDuplicateOrDeadlock = (err: any) =>
  ['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK'].includes(
    err?.code ?? err?.nativeError?.code,
  );

/** A stored date on or before the ISO date D (null = not dated: not counted). */
const onOrBefore = (value: unknown, date: string): boolean => {
  const iso = value ? toIsoDate(value) : null;
  return !!iso && iso <= date;
};

const group = <T>(rows: T[], key: (r: T) => number) => {
  const map = new Map<number, T[]>();
  for (const r of rows) {
    const k = key(r);
    map.set(k, [...(map.get(k) ?? []), r]);
  }
  return map;
};

/**
 * Evenbooks M8-FX R8: revaluation of open foreign balances at a date, its
 * automatic reversal on the next day, void and re-run, and the
 * realized/unrealized gain or loss reports. See the design note, slice 1b.
 */
@Injectable()
export class FxRevaluationService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly resolver: ExchangeRateResolver,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,
    @Inject(ObFxRevaluation.name)
    private readonly runModel: TenantModelProxy<typeof ObFxRevaluation>,
    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(CreditNote.name)
    private readonly creditNoteModel: TenantModelProxy<typeof CreditNote>,
    @Inject(VendorCredit.name)
    private readonly vendorCreditModel: TenantModelProxy<typeof VendorCredit>,
  ) {}

  private date(value: unknown): string {
    const iso =
      value === undefined || value === null || value === ''
        ? null
        : toIsoDate(value);
    if (!iso) {
      throw revalError('INVALID_DATE', 'Enter a valid date (YYYY-MM-DD).');
    }
    return iso;
  }

  private async homeCurrency(): Promise<string> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return meta?.baseCurrency;
  }

  // ---------------------------------------------------------------- items

  /** Control account (A/R or A/P) of each posted document, from its own ledger rows. */
  private async controlAccounts(
    trx: Knex.Transaction,
    referenceType: string,
    accountType: string,
    ids: number[],
  ): Promise<Map<number, { accountId: number; accountNormal: string }>> {
    if (!ids.length) return new Map();
    const rows: Array<{ docId: number; accountId: number }> = await trx(
      'accounts_transactions as t',
    )
      .join('accounts as a', 'a.id', 't.account_id')
      .where('t.reference_type', referenceType)
      .whereIn('t.reference_id', ids)
      .where('a.account_type', accountType)
      .select('t.reference_id as docId', 't.account_id as accountId');
    return new Map(
      rows.map((r) => [
        Number(r.docId),
        {
          accountId: Number(r.accountId),
          accountNormal:
            accountType === 'accounts-payable' ? 'credit' : 'debit',
        },
      ]),
    );
  }

  private async invoiceItems(
    trx: Knex.Transaction,
    date: string,
    home: string,
  ): Promise<RevaluationItem[]> {
    const docs = await this.invoiceModel()
      .query(trx)
      .whereNot('currencyCode', home)
      .whereNotNull('deliveredAt')
      .where('invoiceDate', '<=', date);
    const ids = docs.map((d) => d.id);
    if (!ids.length) return [];
    const control = await this.controlAccounts(
      trx,
      'SaleInvoice',
      'accounts-receivable',
      ids,
    );
    const payments = group(
      await trx('payment_receives_entries as e')
        .join('payment_receives as p', 'p.id', 'e.payment_receive_id')
        .whereIn('e.invoice_id', ids)
        .orderBy([
          { column: 'p.payment_date', order: 'asc' },
          { column: 'p.id', order: 'asc' },
        ])
        .select(
          'e.invoice_id as docId',
          'e.payment_amount as amount',
          'p.payment_date as date',
        ),
      (r: any) => Number(r.docId),
    );
    const credits = group(
      await trx('credit_note_applied_invoice as a')
        .join('credit_notes as c', 'c.id', 'a.credit_note_id')
        .whereIn('a.invoice_id', ids)
        .select(
          'a.invoice_id as docId',
          'a.amount as amount',
          'c.exchange_rate as rate',
          'c.credit_note_date as date',
        ),
      (r: any) => Number(r.docId),
    );
    return docs
      .filter((d) => control.has(d.id))
      .map((d: any) =>
        documentItem('invoice', {
          id: d.id,
          number: d.invoiceNo,
          contactId: d.customerId,
          ...control.get(d.id),
          currencyCode: d.currencyCode,
          total: d.total,
          rate: d.exchangeRate,
          payments: (payments.get(d.id) ?? []).map((p: any) => ({
            amount: p.amount,
            counted: onOrBefore(p.date, date),
          })),
          credits: (credits.get(d.id) ?? []).map((c: any) => ({
            amount: c.amount,
            rate: c.rate,
            counted: onOrBefore(c.date, date),
          })),
          writtenOff: d.writtenoffAmount ?? 0,
          writtenOffCounted: onOrBefore(d.writtenoffAt, date),
        }),
      );
  }

  private async billItems(
    trx: Knex.Transaction,
    date: string,
    home: string,
  ): Promise<RevaluationItem[]> {
    const docs = await this.billModel()
      .query(trx)
      .whereNot('currencyCode', home)
      .whereNotNull('openedAt')
      .where('billDate', '<=', date);
    const ids = docs.map((d) => d.id);
    if (!ids.length) return [];
    const control = await this.controlAccounts(
      trx,
      'Bill',
      'accounts-payable',
      ids,
    );
    const payments = group(
      await trx('bills_payments_entries as e')
        .join('bills_payments as p', 'p.id', 'e.bill_payment_id')
        .whereIn('e.bill_id', ids)
        .orderBy([
          { column: 'p.payment_date', order: 'asc' },
          { column: 'p.id', order: 'asc' },
        ])
        .select(
          'e.bill_id as docId',
          'e.payment_amount as amount',
          'p.payment_date as date',
        ),
      (r: any) => Number(r.docId),
    );
    const credits = group(
      await trx('vendor_credit_applied_bill as a')
        .join('vendor_credits as c', 'c.id', 'a.vendor_credit_id')
        .whereIn('a.bill_id', ids)
        .select(
          'a.bill_id as docId',
          'a.amount as amount',
          'c.exchange_rate as rate',
          'c.vendor_credit_date as date',
        ),
      (r: any) => Number(r.docId),
    );
    return docs
      .filter((d) => control.has(d.id))
      .map((d: any) =>
        documentItem('bill', {
          id: d.id,
          number: d.billNumber,
          contactId: d.vendorId,
          ...control.get(d.id),
          currencyCode: d.currencyCode,
          total: d.total,
          rate: d.exchangeRate,
          payments: (payments.get(d.id) ?? []).map((p: any) => ({
            amount: p.amount,
            counted: onOrBefore(p.date, date),
          })),
          credits: (credits.get(d.id) ?? []).map((c: any) => ({
            amount: c.amount,
            rate: c.rate,
            counted: onOrBefore(c.date, date),
          })),
        }),
      );
  }

  private async creditItems(
    trx: Knex.Transaction,
    date: string,
    home: string,
    kind: 'credit_note' | 'vendor_credit',
  ): Promise<RevaluationItem[]> {
    const cfg =
      kind === 'credit_note'
        ? {
            model: this.creditNoteModel,
            dateColumn: 'creditNoteDate',
            referenceType: 'CreditNote',
            accountType: 'accounts-receivable',
            applied: 'credit_note_applied_invoice',
            creditColumn: 'credit_note_id',
            docTable: 'sales_invoices',
            docColumn: 'invoice_id',
            docDate: 'invoice_date',
            refunds: 'refund_credit_note_transactions',
          }
        : {
            model: this.vendorCreditModel,
            dateColumn: 'vendorCreditDate',
            referenceType: 'VendorCredit',
            accountType: 'accounts-payable',
            applied: 'vendor_credit_applied_bill',
            creditColumn: 'vendor_credit_id',
            docTable: 'bills',
            docColumn: 'bill_id',
            docDate: 'bill_date',
            refunds: 'refund_vendor_credit_transactions',
          };
    const docs: any[] = await (cfg.model as any)()
      .query(trx)
      .whereNot('currencyCode', home)
      .whereNotNull('openedAt')
      .where(cfg.dateColumn, '<=', date);
    const ids = docs.map((d) => d.id);
    if (!ids.length) return [];
    const control = await this.controlAccounts(
      trx,
      cfg.referenceType,
      cfg.accountType,
      ids,
    );
    const applied = group(
      await trx(`${cfg.applied} as a`)
        .join(`${cfg.docTable} as d`, 'd.id', `a.${cfg.docColumn}`)
        .whereIn(`a.${cfg.creditColumn}`, ids)
        .where(`d.${cfg.docDate}`, '<=', date)
        .select(`a.${cfg.creditColumn} as creditId`, 'a.amount as amount'),
      (r: any) => Number(r.creditId),
    );
    const refunds = group(
      await trx(cfg.refunds)
        .whereIn(cfg.creditColumn, ids)
        .where('date', '<=', date)
        .select(`${cfg.creditColumn} as creditId`, 'amount'),
      (r: any) => Number(r.creditId),
    );
    return docs
      .filter((d) => control.has(d.id))
      .map((d) =>
        creditItem(kind, {
          id: d.id,
          number:
            kind === 'credit_note' ? d.creditNoteNumber : d.vendorCreditNumber,
          contactId: kind === 'credit_note' ? d.customerId : d.vendorId,
          ...control.get(d.id),
          currencyCode: d.currencyCode,
          total: d.total,
          rate: d.exchangeRate,
          applied: (applied.get(d.id) ?? []).map((a: any) => a.amount),
          refunds: (refunds.get(d.id) ?? []).map((a: any) => a.amount),
        }),
      );
  }

  /** Foreign bank, cash and credit card accounts (accrual view rows, revaluations excluded). */
  private async accountItems(
    trx: Knex.Transaction,
    date: string,
    home: string,
  ): Promise<RevaluationItem[]> {
    const accounts: Array<{
      id: number;
      name: string;
      currencyCode: string;
      accountNormal: string;
    }> = await trx('accounts')
      .whereIn('account_type', FOREIGN_ACCOUNT_TYPES)
      .whereNotNull('currency_code')
      .whereNot('currency_code', home)
      .select(
        'id',
        'name',
        'currency_code as currencyCode',
        'account_type as accountType',
      )
      .then((rows: any[]) =>
        rows.map((r) => ({
          ...r,
          accountNormal: r.accountType === 'credit-card' ? 'credit' : 'debit',
        })),
      );
    if (!accounts.length) return [];
    const rows = group(
      await trx('accounts_transactions')
        .whereIn(
          'account_id',
          accounts.map((a) => a.id),
        )
        .where('date', '<=', date)
        .whereNotIn('reference_type', [...REVALUATION_TYPES])
        .where((q) => q.whereNull('basis').orWhereNot('basis', 'cash'))
        .select(
          'account_id as accountId',
          'debit',
          'credit',
          'exchange_rate as rate',
          'currency_code as currencyCode',
          'reference_type as referenceType',
          'reference_id as referenceId',
        ),
      (r: any) => Number(r.accountId),
    );
    const sources = await this.sourceAmounts(trx, [...rows.values()].flat());
    return accounts.map((a) => {
      const accountRows = (rows.get(a.id) ?? []) as any[];
      // A source amount is only meaningful when the document has a single row on the account.
      const perDoc = new Map<string, number>();
      const docHome = new Map<string, bigint>();
      for (const r of accountRows) {
        const key = `${r.referenceType}:${r.referenceId}`;
        perDoc.set(key, (perDoc.get(key) ?? 0) + 1);
        docHome.set(
          key,
          (docHome.get(key) ?? 0n) +
            toUnits(r.debit ?? 0, 3) -
            toUnits(r.credit ?? 0, 3),
        );
      }
      // An exact source also applies to a posting and its void reversal
      // (two mirrored rows that net to zero).
      const usesSource = (key: string, src?: { exact?: boolean }) =>
        perDoc.get(key) === 1 ||
        (!!src?.exact && perDoc.get(key) === 2 && docHome.get(key) === 0n);
      return accountItem({
        id: a.id,
        name: a.name,
        accountNormal: a.accountNormal,
        currencyCode: a.currencyCode,
        rows: accountRows.map((r) => {
          const key = `${r.referenceType}:${r.referenceId}`;
          const src = sources.get(key);
          return {
            debit: r.debit,
            credit: r.credit,
            rate: r.rate,
            currencyCode: r.currencyCode,
            sourceAmount:
              src && src.accountId === a.id && usesSource(key, src)
                ? src.amount
                : null,
            sourceExact:
              !!src?.exact && src.accountId === a.id && usesSource(key, src),
          };
        }),
      });
    });
  }

  /**
   * Foreign amount (and account) of the source documents that post one row
   * to a bank, cash or card account. Used only when it converts to the
   * stored home amount (accountItem checks), so a wrong match is ignored.
   */
  private async sourceAmounts(
    trx: Knex.Transaction,
    rows: Array<{ referenceType: string; referenceId: number }>,
  ): Promise<
    Map<string, { amount: unknown; accountId: number; exact?: boolean }>
  > {
    const out = new Map<
      string,
      { amount: unknown; accountId: number; exact?: boolean }
    >();
    for (const [type, src] of Object.entries(BANK_ROW_SOURCES)) {
      const ids = [
        ...new Set(
          rows
            .filter((r) => r.referenceType === type)
            .map((r) => Number(r.referenceId)),
        ),
      ];
      if (!ids.length) continue;
      const list: any[] = await trx(src.table)
        .whereIn('id', ids)
        .select('id', `${src.amount} as amount`, `${src.account} as accountId`);
      for (const d of list) {
        out.set(`${type}:${d.id}`, {
          amount: d.amount,
          accountId: Number(d.accountId),
          exact: !!src.exact,
        });
      }
    }
    return out;
  }

  async loadItems(
    trx: Knex.Transaction,
    date: string,
  ): Promise<RevaluationItem[]> {
    const home = await this.homeCurrency();
    const items = [
      ...(await this.invoiceItems(trx, date, home)),
      ...(await this.creditItems(trx, date, home, 'credit_note')),
      ...(await this.billItems(trx, date, home)),
      ...(await this.creditItems(trx, date, home, 'vendor_credit')),
      ...(await this.accountItems(trx, date, home)),
    ];
    // A settled document (nothing open in its currency) is not revalued; an
    // account is listed while it has a balance or can't be computed exactly.
    return items.filter((i) =>
      i.kind === 'account'
        ? !!i.notRevalued || i.foreignOpen !== 0n || i.bookedHome !== 0n
        : i.foreignOpen !== 0n,
    );
  }

  /** Rate per currency: the entered one, else the stored rate on or before the date (R5). */
  async ratesFor(
    items: RevaluationItem[],
    date: string,
    entered: Record<string, unknown> = {},
    trx?: Knex.Transaction,
  ): Promise<Record<string, string>> {
    const rates: Record<string, string> = {};
    const currencies = [
      ...new Set(
        items.filter((i) => !i.notRevalued).map((i) => i.currencyCode),
      ),
    ].sort();
    const given: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entered ?? {})) {
      const ccy = String(key).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(ccy)) {
        throw revalError(
          'INVALID_CURRENCY_CODE',
          `${key} is not a 3-letter currency code.`,
          { currencyCode: key },
        );
      }
      if (!currencies.includes(ccy)) {
        throw revalError(
          'RATE_UNUSED',
          `There is nothing open in ${ccy} to revalue on this date.`,
          { currencyCode: ccy, currencies },
        );
      }
      given[ccy] = value;
    }
    for (const ccy of currencies) {
      const raw = given[ccy];
      if (raw !== undefined && raw !== null && raw !== '') {
        const rate = normalizeRateInput(raw);
        if (!rate) {
          throw fxError(
            'INVALID_EXCHANGE_RATE',
            `Enter a rate for ${ccy} greater than 0 with at most 9 decimals.`,
            { currencyCode: ccy },
          );
        }
        rates[ccy] = rate;
      } else {
        rates[ccy] = await this.resolver.resolve(ccy, date, trx);
      }
    }
    return rates;
  }

  // ---------------------------------------------------------------- runs

  private present(run: ObFxRevaluation) {
    return {
      id: run.id,
      date: toIsoDate(run.date),
      reversalDate: toIsoDate(run.reversalDate),
      status: run.voidedAt ? 'voided' : 'posted',
      gainLoss: centsToNumber(toCents(run.gainLoss)),
      journalType: run.journalType,
      reversalType: run.reversalType,
      rates: ratesList(parseJson<Record<string, string>>(run.rates, {})),
      lines: parseJson<unknown[]>(run.lines, []),
      voidedAt: run.voidedAt ?? null,
    };
  }

  list(query: { includeVoided?: boolean | string } = {}) {
    const includeVoided =
      query.includeVoided === undefined ||
      query.includeVoided === true ||
      query.includeVoided === 'true';
    return this.uow.withTransaction(async (trx) => {
      const runs = await this.runModel()
        .query(trx)
        .onBuild((q) => {
          if (!includeVoided) q.whereNull('voided_at');
        })
        .orderBy([
          { column: 'date', order: 'desc' },
          { column: 'id', order: 'desc' },
        ]);
      return { revaluations: runs.map((r) => this.present(r)) };
    });
  }

  get(id: number) {
    return this.uow.withTransaction(async (trx) =>
      this.present(await this.findRun(id, trx)),
    );
  }

  private async findRun(id: number, trx: Knex.Transaction, lock = false) {
    const q = this.runModel().query(trx).findById(id);
    const run = await (lock ? q.forUpdate() : q);
    if (!run) {
      throw revalError(
        'NOT_FOUND',
        'The revaluation was not found.',
        { id },
        HttpStatus.NOT_FOUND,
      );
    }
    return run;
  }

  /**
   * Posts the revaluation at `date` and its reversal at date + 1. A posted
   * run for the same date is voided first (same transaction). Both dates
   * pass the closing-date check before anything is written.
   */
  create(dto: { date: unknown; rates?: Record<string, unknown> }) {
    const date = this.date(dto?.date);
    const reversalDate = moment(date).add(1, 'day').format('YYYY-MM-DD');
    return this.uow.withTransaction(async (trx) => {
      await this.lockingGuard.transactionsLockingGuard(date, LOCK_GROUP);
      await this.lockingGuard.transactionsLockingGuard(
        reversalDate,
        LOCK_GROUP,
      );
      const previous = await this.runModel()
        .query(trx)
        .where('date', date)
        .whereNull('voided_at')
        .forUpdate();
      for (const run of previous) await this.voidInTransaction(run, trx);

      const items = await this.loadItems(trx, date);
      const rates = await this.ratesFor(items, date, dto?.rates ?? {}, trx);
      const lines = revalueItems(items, rates);
      if (!lines.some((l) => l.adjustment !== 0n)) {
        throw revalError(
          'NOTHING_TO_POST',
          'Nothing to revalue: every open foreign balance is already at the rate of this date.',
          {
            date,
            rates: ratesList(rates),
            notRevalued: serializeNotRevalued(items),
          },
        );
      }
      const gainLossAccount = requireGainLossAccountId(
        await findGainLossAccount(trx),
        true,
      );
      const total = totalAdjustment(lines);
      const run = await this.runModel()
        .query(trx)
        .insertAndFetch({
          date,
          // Unique while posted: a concurrent run of the same date fails here.
          postedDate: date,
          reversalDate,
          journalType: REVALUATION_TYPE,
          reversalType: REVALUATION_REVERSAL_TYPE,
          gainLoss: centsToNumber(total),
          rates: JSON.stringify(rates),
          lines: JSON.stringify(lines.map(serializeLine)),
          userId: this.cls.get('userId') ?? null,
        } as any)
        .catch((err: any) => {
          if (isDuplicateOrDeadlock(err)) {
            throw revalError(
              'ALREADY_POSTED',
              'Another revaluation for this date was posted at the same time. Reload and try again.',
              { date },
              HttpStatus.CONFLICT,
            );
          }
          throw err;
        });
      const entries = buildRevaluationEntries(lines, {
        runId: run.id,
        date,
        homeCurrency: await this.homeCurrency(),
        gainLossAccountId: gainLossAccount,
        transactionNumber: `FXR-${run.id}`,
        userId: this.cls.get('userId') ?? null,
      });
      const reversal = reverseRevaluationEntries(entries, reversalDate);
      const imbalance = ledgerImbalance([...entries]);
      if (imbalance.accrual !== 0n || imbalance.cash !== 0n) {
        throw revalError('UNBALANCED', 'The revaluation does not balance.', {
          accrual: String(imbalance.accrual),
          cash: String(imbalance.cash),
        });
      }
      await this.ledgerStorage.commit(new Ledger(entries), trx);
      await this.ledgerStorage.commit(new Ledger(reversal), trx);
      return {
        ...this.present(run),
        notRevalued: serializeNotRevalued(items),
      };
    });
  }

  /** Void: reverses what is still open on both journals, on their own dates; the run is kept. */
  void(id: number) {
    return this.uow.withTransaction(async (trx) => {
      const run = await this.findRun(id, trx, true);
      if (run.voidedAt) {
        throw revalError(
          'ALREADY_VOIDED',
          'The revaluation is already voided.',
          { id },
        );
      }
      await this.voidInTransaction(run, trx);
      return this.present(await this.findRun(id, trx));
    });
  }

  private async voidInTransaction(run: ObFxRevaluation, trx: Knex.Transaction) {
    const userId = this.cls.get<number>('userId') ?? null;
    for (const type of [run.journalType, run.reversalType]) {
      const rows = await this.transactionModel()
        .query(trx)
        .where('referenceType', type)
        .where('referenceId', run.id)
        .forUpdate()
        .withGraphFetched('account');
      const reversal = buildOpenRowsReversal(rows as any, [], userId);
      if (!reversal.length) continue;
      for (const d of [...new Set(reversal.map((e) => toIsoDate(e.date)))]) {
        await this.lockingGuard.transactionsLockingGuard(d, LOCK_GROUP);
      }
      await this.ledgerStorage.commit(new Ledger(reversal), trx);
    }
    await this.runModel()
      .query(trx)
      .findById(run.id)
      .patch({
        voidedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        voidedBy: userId,
        postedDate: null,
      } as any);
  }

  // ---------------------------------------------------------------- reports

  async realized(query: { fromDate?: unknown; toDate?: unknown }) {
    const toDate = query?.toDate
      ? this.date(query.toDate)
      : moment().format('YYYY-MM-DD');
    const fromDate = query?.fromDate
      ? this.date(query.fromDate)
      : moment(toDate).startOf('year').format('YYYY-MM-DD');
    if (fromDate > toDate) {
      throw revalError(
        'INVALID_DATE_RANGE',
        'The start date must be on or before the end date.',
        { fromDate, toDate },
      );
    }
    return this.uow.withTransaction(async (trx) => {
      const account = await findGainLossAccount(trx);
      const rows = account?.id
        ? await trx('accounts_transactions')
            .where('account_id', account.id)
            .whereBetween('date', [fromDate, toDate])
            .where((q) => q.whereNull('basis').orWhereNot('basis', 'cash'))
            .select(
              'date',
              'reference_type as transactionType',
              'reference_id as transactionId',
              'transaction_number as transactionNumber',
              'debit',
              'credit',
            )
        : [];
      return {
        fromDate,
        toDate,
        currencyCode: await this.homeCurrency(),
        accountId: account?.id ?? null,
        ...realizedGainLoss(rows),
      };
    });
  }

  unrealized(query: { asOfDate?: unknown; rates?: Record<string, unknown> }) {
    const asOfDate = query?.asOfDate
      ? this.date(query.asOfDate)
      : moment().format('YYYY-MM-DD');
    return this.uow.withTransaction(async (trx) => {
      const items = await this.loadItems(trx, asOfDate);
      const rates = await this.ratesFor(items, asOfDate, query?.rates, trx);
      const lines: RevaluationLine[] = revalueItems(items, rates);
      const posted = await this.runModel()
        .query(trx)
        .where('date', asOfDate)
        .whereNull('voided_at')
        .orderBy('id', 'desc')
        .first();
      return {
        currencyCode: await this.homeCurrency(),
        ...unrealizedGainLoss(
          asOfDate,
          rates,
          lines,
          posted
            ? {
                id: posted.id,
                gainLoss: centsToNumber(toCents(posted.gainLoss)),
              }
            : null,
          serializeNotRevalued(items),
        ),
      };
    });
  }
}
