import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { Budget } from '@/modules/Budgets/models/Budget';
import { BudgetEntry } from '@/modules/Budgets/models/BudgetEntry';
import { BudgetType } from '@/modules/Budgets/types/Budgets.types';
import { Contact } from '@/modules/Contacts/models/Contact';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { AccountingBasisService } from '@/modules/FinancialStatements/common/AccountingBasisService';
import { DimensionSettingsService } from '../Dimensions/DimensionSettings.service';
import { ReportDimensionFilter } from '../Dimensions/dimensions.utils';
import { LedgerRowsReader } from '../Reports/LedgerRowsReader.service';
import { PNL_ACCOUNT_TYPES } from '../Reports/pnlColumns';
import {
  Milli,
  ZERO,
  milliToCents,
  milliToNumber,
  normalAmount,
  toMilli,
} from '../Reports/money';
import { AccountInfo, Basis, LedgerRow } from '../Reports/report.types';
import {
  BUDGET_ERRORS,
  BudgetInterval,
  BudgetSubdivision,
  MonthlyLine,
  assertSubdivisionChange,
  budgetPeriods,
  cellsToMonthlyLines,
  fiscalYearRange,
  rollUpLines,
  shiftMonth,
} from './budgetMath';
import {
  BudgetPrefillDto,
  CopyObBudgetDto,
  CreateObBudgetDto,
  EditObBudgetDto,
  SaveBudgetGridDto,
} from './dtos/ObBudgets.dto';
import { ObBudgetLine } from './models/ObBudgetLine.model';
import { ObBudgetSetting } from './models/ObBudgetSetting.model';
import {
  AbilityLike,
  assertPrefillAllowed,
  assertSubdivisionAllowed,
} from './budgetAccess';

export interface ObBudgetView {
  id: number;
  name: string;
  fiscalYear: number;
  interval: BudgetInterval;
  subdivideBy: BudgetSubdivision;
  fromDate: string;
  toDate: string;
  hasLines: boolean;
  createdAt: string | null;
}

export interface LoadedBudget {
  budget: Budget;
  settings: ObBudgetSetting;
}

/** One subdivision's ledger rows (key 0 = Not specified / not subdivided). */
export interface SubdivisionRows {
  key: number;
  rows: LedgerRow[];
}

const SECTION_OF: Record<string, string> = {
  income: 'income',
  'cost-of-goods-sold': 'cost_of_goods_sold',
  expense: 'expenses',
  'other-income': 'other_income',
  'other-expense': 'other_expenses',
};

const isoDay = (value: unknown): string =>
  value instanceof Date
    ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    : String(value ?? '').slice(0, 10);

const monthOf = (iso: string) => `${iso.slice(0, 7)}-01`;

/** Exact DECIMAL string of an amount rounded to cents, e.g. "-1234.50". */
export const centsString = (milli: Milli): string => {
  const cents = milliToCents(milli);
  const abs = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

const notFound = () =>
  new ServiceError(
    BUDGET_ERRORS.BUDGET_NOT_FOUND,
    'Budget not found.',
    undefined,
    HttpStatus.NOT_FOUND,
  );

/**
 * Evenbooks M7.4c: budgets with an interval and an optional subdivision
 * (class, location or customer), entered in a grid. Lines are monthly; the
 * upstream `budget_entries` total of each account and month is rewritten in
 * the same transaction (AR5). Nothing here writes the ledger (AR1).
 */
@Injectable()
export class ObBudgetsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reader: LedgerRowsReader,
    private readonly basisService: AccountingBasisService,
    private readonly dimensions: DimensionSettingsService,
    @Inject(Budget.name)
    private readonly budgetModel: TenantModelProxy<typeof Budget>,
    @Inject(BudgetEntry.name)
    private readonly entryModel: TenantModelProxy<typeof BudgetEntry>,
    @Inject(ObBudgetSetting.name)
    private readonly settingModel: TenantModelProxy<typeof ObBudgetSetting>,
    @Inject(ObBudgetLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObBudgetLine>,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
  ) {}

  // ---------------------------------------------------------------- reads

  public async list(): Promise<{ budgets: ObBudgetView[] }> {
    const settings = await this.settingModel().query();
    if (!settings.length) return { budgets: [] };
    const budgets = await this.budgetModel()
      .query()
      .whereIn(
        'id',
        settings.map((s) => s.budgetId),
      );
    const withLines = new Set(
      (
        (await this.lineModel()
          .query()
          .distinct('budgetId')
          .whereIn(
            'budgetId',
            settings.map((s) => s.budgetId),
          )) as Array<{ budgetId: number }>
      ).map((r) => r.budgetId),
    );
    const byId = new Map(budgets.map((b) => [b.id, b]));
    const views = settings
      .filter((s) => byId.has(s.budgetId))
      .map((s) =>
        this.view(byId.get(s.budgetId)!, s, withLines.has(s.budgetId)),
      );
    views.sort(
      (a, b) => b.fiscalYear - a.fiscalYear || a.name.localeCompare(b.name),
    );
    return { budgets: views };
  }

  public async get(
    id: number,
    trx?: Knex.Transaction,
  ): Promise<{ budget: ObBudgetView }> {
    const loaded = await this.load(id, trx);
    return { budget: await this.viewOf(loaded, trx) };
  }

  public async load(id: number, trx?: Knex.Transaction): Promise<LoadedBudget> {
    const budget = await this.budgetModel().query(trx).findById(id);
    if (!budget) throw notFound();
    const settings = await this.settingModel()
      .query(trx)
      .findOne({ budgetId: id });
    if (!settings) {
      throw new ServiceError(
        BUDGET_ERRORS.BUDGET_NOT_EVENBOOKS,
        'This budget was made in the classic app; open it there.',
      );
    }
    return { budget, settings };
  }

  private view(
    budget: Budget,
    settings: ObBudgetSetting,
    hasLines: boolean,
  ): ObBudgetView {
    return {
      id: budget.id,
      name: budget.name,
      fiscalYear: settings.fiscalYear,
      interval: settings.interval,
      subdivideBy: settings.subdivideBy,
      fromDate: isoDay(budget.fromDate),
      toDate: isoDay(budget.toDate),
      hasLines,
      createdAt: (budget as any).createdAt
        ? new Date((budget as any).createdAt).toISOString()
        : null,
    };
  }

  private async viewOf(
    { budget, settings }: LoadedBudget,
    trx?: Knex.Transaction,
  ) {
    return this.view(budget, settings, await this.hasLines(budget.id, trx));
  }

  private async hasLines(budgetId: number, trx?: Knex.Transaction) {
    const row = await this.lineModel().query(trx).findOne({ budgetId });
    return Boolean(row);
  }

  /** P&L accounts (the only ones a budget accepts). */
  public async pnlAccounts(): Promise<Map<number, AccountInfo>> {
    const accounts = await this.reader.accounts();
    return new Map(
      [...accounts].filter(([, a]) =>
        PNL_ACCOUNT_TYPES.includes(a.accountType),
      ),
    );
  }

  /** The class/location options or customers a budget may be subdivided by. */
  public async subdivisions(
    subdivideBy: BudgetSubdivision,
  ): Promise<Array<{ id: number; name: string }>> {
    if (subdivideBy === 'none') return [];
    if (subdivideBy === 'customer') {
      const customers = await this.contactModel()
        .query()
        .where('contactService', 'customer')
        .orderBy('displayName');
      return customers.map((c: any) => ({ id: c.id, name: c.displayName }));
    }
    const options = await this.dimensions.getOptions(subdivideBy, true);
    return options.map((o: any) => ({ id: o.id, name: o.name }));
  }

  public async grid(
    id: number,
    subdivisionId: number | null | undefined,
    ability: AbilityLike | undefined,
  ) {
    const loaded = await this.load(id);
    const { budget, settings } = loaded;
    assertSubdivisionAllowed(ability, settings.subdivideBy);
    const subdivisions = await this.subdivisions(settings.subdivideBy);
    const key = this.resolveSubdivision(
      settings.subdivideBy,
      subdivisions,
      subdivisionId,
      true,
    );
    const periods = budgetPeriods(isoDay(budget.fromDate), settings.interval);
    const periodOf = new Map<string, string>();
    periods.forEach((p) => p.months.forEach((m) => periodOf.set(m, p.key)));
    const lines = await this.lineModel()
      .query()
      .where({ budgetId: id, subdivisionId: key });
    const cells = new Map<number, Map<string, Milli>>();
    lines.forEach((line) => {
      const period = periodOf.get(monthOf(isoDay(line.month)));
      if (!period) return;
      const byPeriod = cells.get(line.accountId) ?? new Map<string, Milli>();
      byPeriod.set(
        period,
        (byPeriod.get(period) ?? ZERO) + toMilli(line.amount),
      );
      cells.set(line.accountId, byPeriod);
    });
    const accounts = [...(await this.pnlAccounts()).values()]
      .filter((a) => a.active !== false || cells.has(a.id))
      .sort(
        (a, b) =>
          PNL_ACCOUNT_TYPES.indexOf(a.accountType) -
            PNL_ACCOUNT_TYPES.indexOf(b.accountType) ||
          (a.code ?? '').localeCompare(b.code ?? '') ||
          a.name.localeCompare(b.name),
      )
      .map((a) => {
        const byPeriod = cells.get(a.id) ?? new Map<string, Milli>();
        const out: Record<string, number> = {};
        let total = ZERO;
        periods.forEach((p) => {
          const v = byPeriod.get(p.key) ?? ZERO;
          total += v;
          out[p.key] = milliToNumber(v);
        });
        return {
          id: a.id,
          name: a.name,
          code: a.code ?? null,
          accountType: a.accountType,
          section: SECTION_OF[a.accountType],
          parentAccountId: a.parentAccountId,
          cells: out,
          total: milliToNumber(total),
        };
      });
    return {
      budget: await this.viewOf(loaded),
      subdivisionId: key === 0 ? null : key,
      subdivisions,
      periods,
      accounts,
    };
  }

  /** Subdivision key to store (0 = none). */
  private resolveSubdivision(
    subdivideBy: BudgetSubdivision,
    subdivisions: Array<{ id: number }>,
    requested: number | null | undefined,
    defaultFirst: boolean,
  ): number {
    if (subdivideBy === 'none') {
      if (requested) {
        throw new ServiceError(
          BUDGET_ERRORS.BUDGET_SUBDIVISION_INVALID,
          'This budget is not subdivided.',
        );
      }
      return 0;
    }
    if (!requested) {
      if (defaultFirst && subdivisions.length) return subdivisions[0].id;
      throw new ServiceError(
        BUDGET_ERRORS.BUDGET_SUBDIVISION_INVALID,
        `Choose a ${subdivideBy} for this budget.`,
      );
    }
    if (!subdivisions.some((s) => s.id === requested)) {
      throw new ServiceError(
        BUDGET_ERRORS.BUDGET_SUBDIVISION_INVALID,
        `Unknown ${subdivideBy}: ${requested}`,
      );
    }
    return requested;
  }

  // --------------------------------------------------------------- writes

  /**
   * Creates the header and settings (and pre-filled lines). With `trx` the
   * work joins the caller's transaction and nothing is committed here.
   * `unassignedTotal` is the pre-filled actuals left out because they had no
   * class, location or customer (always 0 without a subdivided pre-fill).
   */
  public async create(
    dto: CreateObBudgetDto,
    ability: AbilityLike | undefined,
    trx?: Knex.Transaction,
  ): Promise<{ budget: ObBudgetView; unassignedTotal: number }> {
    assertPrefillAllowed(ability, dto.prefillYear);
    assertSubdivisionAllowed(ability, dto.subdivideBy);
    const name = (dto.name ?? '').trim();
    if (!name) {
      throw new ServiceError(
        BUDGET_ERRORS.BUDGET_NAME_REQUIRED,
        'Enter a name.',
      );
    }
    const subdivideBy = dto.subdivideBy ?? 'none';
    if (subdivideBy === 'class' || subdivideBy === 'location') {
      // Fails with CLASS/LOCATION_TRACKING_OFF when the dimension is off.
      await this.dimensions.getDimensionCategoryId(subdivideBy);
    }
    const startMonth = await this.reader.fiscalStartMonth();
    const range = fiscalYearRange(dto.fiscalYear, startMonth);
    const { lines: prefill, unassignedTotal } = dto.prefillYear
      ? await this.prefillLines({
          fiscalYear: dto.fiscalYear,
          sourceYear: dto.prefillYear,
          subdivideBy,
          basis: dto.basis,
        })
      : { lines: [], unassignedTotal: ZERO };

    const id = await this.uow.withTransaction(async (trx: Knex.Transaction) => {
      const inserted = await this.budgetModel()
        .query(trx)
        .insert({
          name,
          description: '',
          fromDate: range.from,
          toDate: range.to,
          budgetType: BudgetType.ProfitAndLoss,
        } as any);
      await this.settingModel()
        .query(trx)
        .insert({
          budgetId: inserted.id,
          interval: dto.interval,
          subdivideBy,
          fiscalYear: dto.fiscalYear,
        } as any);
      if (prefill.length) {
        await this.insertLines(trx, inserted.id, prefill);
        await this.syncEntries(trx, inserted.id);
      }
      return inserted.id;
    }, trx as any);
    return {
      ...(await this.get(id, trx)),
      unassignedTotal: milliToNumber(unassignedTotal),
    };
  }

  public async update(
    id: number,
    dto: EditObBudgetDto,
    ability: AbilityLike | undefined,
  ) {
    assertSubdivisionAllowed(ability, dto.subdivideBy);
    await this.uow.withTransaction(async (trx: Knex.Transaction) => {
      await this.lock(trx, id);
      const { settings } = await this.load(id, trx);
      assertSubdivisionChange(
        settings.subdivideBy,
        dto.subdivideBy,
        await this.hasLines(id, trx),
      );
      if (dto.subdivideBy === 'class' || dto.subdivideBy === 'location') {
        await this.dimensions.getDimensionCategoryId(dto.subdivideBy);
      }
      if (dto.name !== undefined) {
        const name = dto.name.trim();
        if (!name) {
          throw new ServiceError(
            BUDGET_ERRORS.BUDGET_NAME_REQUIRED,
            'Enter a name.',
          );
        }
        await this.budgetModel()
          .query(trx)
          .findById(id)
          .patch({ name } as any);
      }
      const patch: Partial<ObBudgetSetting> = {};
      if (dto.interval) patch.interval = dto.interval;
      if (dto.subdivideBy) patch.subdivideBy = dto.subdivideBy;
      if (Object.keys(patch).length) {
        await this.settingModel().query(trx).findById(settings.id).patch(patch);
      }
    });
    return this.get(id);
  }

  /** Budgets do not post, so deleting is a real delete (lines and entries cascade). */
  public async delete(id: number): Promise<{ id: number }> {
    await this.uow.withTransaction(async (trx: Knex.Transaction) => {
      // Lock first so a concurrent grid save or copy cannot interleave.
      await this.lock(trx, id);
      await this.load(id, trx);
      await this.lineModel().query(trx).where({ budgetId: id }).delete();
      await this.entryModel().query(trx).where({ budgetId: id }).delete();
      await this.settingModel().query(trx).where({ budgetId: id }).delete();
      await this.budgetModel().query(trx).findById(id).delete();
    });
    return { id };
  }

  /** Header, settings and lines in one transaction, so a failure leaves no half copy. */
  public async copy(
    id: number,
    dto: CopyObBudgetDto,
    ability: AbilityLike | undefined,
  ) {
    const newId = await this.uow.withTransaction(
      async (trx: Knex.Transaction) => {
        // Lock the source so a concurrent grid save cannot change it mid-copy.
        await this.lock(trx, id);
        const { budget, settings } = await this.load(id, trx);
        assertSubdivisionAllowed(ability, settings.subdivideBy);
        const fiscalYear = dto.fiscalYear ?? settings.fiscalYear;
        const shift = (fiscalYear - settings.fiscalYear) * 12;
        const created = await this.create(
          {
            name: dto.name,
            fiscalYear,
            interval: settings.interval,
            subdivideBy: settings.subdivideBy,
          },
          ability,
          trx,
        );
        const lines = await this.lineModel()
          .query(trx)
          .where({ budgetId: budget.id });
        if (lines.length) {
          await this.insertLines(
            trx,
            created.budget.id,
            lines.map((l) => ({
              accountId: l.accountId,
              month: shiftMonth(monthOf(isoDay(l.month)), shift),
              subdivisionId: l.subdivisionId,
              amount: toMilli(l.amount),
            })),
          );
          await this.syncEntries(trx, created.budget.id);
        }
        return created.budget.id;
      },
    );
    return this.get(newId);
  }

  public async saveGrid(
    id: number,
    dto: SaveBudgetGridDto,
    ability: AbilityLike | undefined,
  ) {
    const key = await this.uow.withTransaction(
      async (trx: Knex.Transaction) => {
        await this.lock(trx, id);
        // Read settings under the lock: a concurrent edit may have changed
        // the subdivision or interval since the request arrived.
        const { budget, settings } = await this.load(id, trx);
        assertSubdivisionAllowed(ability, settings.subdivideBy);
        const subdivisions = await this.subdivisions(settings.subdivideBy);
        const key = this.resolveSubdivision(
          settings.subdivideBy,
          subdivisions,
          dto.subdivisionId,
          false,
        );
        const accounts = await this.pnlAccounts();
        dto.cells.forEach((cell) => {
          if (!accounts.has(cell.accountId)) {
            throw new ServiceError(
              BUDGET_ERRORS.BUDGET_ACCOUNT_NOT_PNL,
              `Account ${cell.accountId} is not an income or expense account.`,
            );
          }
        });
        const periods = budgetPeriods(
          isoDay(budget.fromDate),
          settings.interval,
        );
        const lines = cellsToMonthlyLines(dto.cells, periods);
        const byAccount = new Map<number, string[]>();
        lines.forEach((l) => {
          byAccount.set(l.accountId, [
            ...(byAccount.get(l.accountId) ?? []),
            l.month,
          ]);
        });
        for (const [accountId, months] of byAccount) {
          await this.lineModel()
            .query(trx)
            .where({ budgetId: id, subdivisionId: key, accountId })
            .whereIn('month', months)
            .delete();
        }
        await this.insertLines(
          trx,
          id,
          lines
            .filter((l) => l.amount !== ZERO)
            .map((l) => ({ ...l, subdivisionId: key })),
        );
        await this.syncEntries(trx, id);
        return key;
      },
    );
    return this.grid(id, key || null, ability);
  }

  /** Locks the budget row so concurrent grid saves serialise. */
  private async lock(trx: Knex.Transaction, id: number) {
    const row = await this.budgetModel().query(trx).findById(id).forUpdate();
    if (!row) throw notFound();
  }

  private async insertLines(
    trx: Knex.Transaction,
    budgetId: number,
    lines: Array<MonthlyLine & { subdivisionId: number }>,
  ) {
    const now = new Date();
    const rows = lines
      .filter((l) => l.amount !== ZERO)
      .map((l) => ({
        budgetId,
        accountId: l.accountId,
        month: l.month,
        subdivisionId: l.subdivisionId,
        amount: centsString(l.amount),
        createdAt: now,
        updatedAt: now,
      }));
    for (let i = 0; i < rows.length; i += 500) {
      await trx('obBudgetLines').insert(rows.slice(i, i + 500));
    }
  }

  /**
   * Rewrites the budget's upstream `budget_entries` as Σ lines per account and
   * month (AR5), so the upstream Budget vs Actual sees the same totals.
   */
  private async syncEntries(trx: Knex.Transaction, budgetId: number) {
    const lines = await this.lineModel().query(trx).where({ budgetId });
    const totals = rollUpLines(
      lines.map((l) => ({
        accountId: l.accountId,
        month: monthOf(isoDay(l.month)),
        amount: toMilli(l.amount),
      })),
    ).filter((t) => t.amount !== ZERO);
    await this.entryModel().query(trx).where({ budgetId }).delete();
    const now = new Date();
    const rows = totals.map((t) => ({
      budgetId,
      accountId: t.accountId,
      date: t.month,
      amount: centsString(t.amount),
      createdAt: now,
      updatedAt: now,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await trx('budgetEntries').insert(rows.slice(i, i + 500));
    }
  }

  // ----------------------------------------------------- actuals & prefill

  /**
   * Ledger rows of P&L accounts in a range, split by subdivision. Class and
   * Location use the A2 report filter (one read per option, then Not
   * specified); Customer uses the transaction contact as P&L by Customer does.
   */
  public async actualsBySubdivision(
    range: { from: string; to: string },
    basis: Basis,
    subdivideBy: BudgetSubdivision,
    accountIds: number[],
  ): Promise<SubdivisionRows[]> {
    const read = (dimension: ReportDimensionFilter | null) =>
      this.reader.read({
        fromDate: range.from,
        toDate: range.to,
        basis,
        accountIds,
        dimension,
      });
    if (subdivideBy === 'none') return [{ key: 0, rows: await read(null) }];
    if (subdivideBy === 'customer') {
      const rows = await read(null);
      const parts = new Map<number, LedgerRow[]>();
      rows.forEach((r) => {
        const k = r.contactKind === 'customer' && r.contactId ? r.contactId : 0;
        parts.set(k, [...(parts.get(k) ?? []), r]);
      });
      return [...parts].map(([key, list]) => ({ key, rows: list }));
    }
    const categoryId =
      await this.dimensions.getDimensionCategoryId(subdivideBy);
    const options = await this.dimensions.getOptions(subdivideBy, true);
    const out: SubdivisionRows[] = [];
    // Sequential on purpose: the dimension filter lives in the request context.
    for (const option of options) {
      out.push({
        key: option.id,
        rows: await read({ optionIds: [option.id], unassignedCategoryIds: [] }),
      });
    }
    out.push({
      key: 0,
      rows: await read({ optionIds: [], unassignedCategoryIds: [categoryId] }),
    });
    return out;
  }

  /**
   * Monthly lines from a past fiscal year's actuals, moved to the budget's
   * year. A subdivided budget has no "Not specified" row, so actuals without a
   * class/location/customer are left out; `unassignedTotal` sums them (per
   * account, as a positive amount) so the caller can say so.
   */
  public async prefillLines(dto: BudgetPrefillDto): Promise<{
    lines: Array<MonthlyLine & { subdivisionId: number }>;
    unassignedTotal: Milli;
  }> {
    const startMonth = await this.reader.fiscalStartMonth();
    const source = fiscalYearRange(dto.sourceYear, startMonth);
    const shift = (dto.fiscalYear - dto.sourceYear) * 12;
    const basis = (await this.basisService.resolve(dto.basis as any)) as Basis;
    const accounts = await this.pnlAccounts();
    const parts = await this.actualsBySubdivision(
      source,
      basis,
      dto.subdivideBy ?? 'none',
      [...accounts.keys()],
    );
    const sums = new Map<string, MonthlyLine & { subdivisionId: number }>();
    const unassigned = new Map<number, Milli>();
    const subdivided = Boolean(dto.subdivideBy && dto.subdivideBy !== 'none');
    parts.forEach(({ key, rows }) => {
      if (subdivided && key === 0) {
        rows.forEach((r) => {
          const account = accounts.get(r.accountId);
          if (!account) return;
          unassigned.set(
            r.accountId,
            (unassigned.get(r.accountId) ?? ZERO) +
              normalAmount(r.debit, r.credit, account.normal),
          );
        });
        return;
      }
      rows.forEach((r) => {
        const account = accounts.get(r.accountId);
        if (!account) return;
        const month = shiftMonth(monthOf(r.date), shift);
        const id = `${key}|${r.accountId}|${month}`;
        const current = sums.get(id);
        sums.set(id, {
          accountId: r.accountId,
          month,
          subdivisionId: key,
          amount:
            (current?.amount ?? ZERO) +
            normalAmount(r.debit, r.credit, account.normal),
        });
      });
    });
    const lines = [...sums.values()]
      .map((l) => ({ ...l, amount: milliToCents(l.amount) * 10n }))
      .filter((l) => l.amount !== ZERO);
    let unassignedTotal = ZERO;
    unassigned.forEach((v) => {
      const cents = milliToCents(v) * 10n;
      unassignedTotal += cents < ZERO ? -cents : cents;
    });
    return { lines, unassignedTotal };
  }

  /** Preview of a pre-fill (no write). */
  public async prefill(
    dto: BudgetPrefillDto,
    ability: AbilityLike | undefined,
  ) {
    assertSubdivisionAllowed(ability, dto.subdivideBy);
    const { lines, unassignedTotal } = await this.prefillLines(dto);
    return {
      unassignedTotal: milliToNumber(unassignedTotal),
      cells: lines.map((l) => ({
        accountId: l.accountId,
        subdivisionId: l.subdivisionId || null,
        month: l.month,
        amount: milliToNumber(l.amount),
      })),
    };
  }
}
