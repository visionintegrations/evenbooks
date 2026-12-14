import { Inject, Injectable } from '@nestjs/common';
import { AccountingBasisService } from '@/modules/FinancialStatements/common/AccountingBasisService';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  AccountColumnSums,
  ColumnDef,
  sumByAccountAndColumn,
} from '../Reports/pnlColumns';
import { Milli, ZERO, milliToNumber, toMilli } from '../Reports/money';
import { AccountInfo, Basis, LedgerRow } from '../Reports/report.types';
import { budgetPeriods } from './budgetMath';
import {
  BudgetReportColumn,
  buildBudgetOverview,
  buildBudgetVsActuals,
  rowTotal,
} from './budgetReport';
import {
  BudgetReportColumns,
  BudgetReportQueryDto,
} from './dtos/ObBudgets.dto';
import { ObBudgetLine } from './models/ObBudgetLine.model';
import { LoadedBudget, ObBudgetsService } from './ObBudgets.service';
import { AbilityLike, assertSubdivisionAllowed } from './budgetAccess';

const HIDDEN = '__all';
const NOT_SPECIFIED = 's_0';

const isoDay = (value: unknown): string =>
  value instanceof Date
    ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    : String(value ?? '').slice(0, 10);

const monthOf = (iso: string) => `${iso.slice(0, 7)}-01`;
const monthKey = (month: string) =>
  `m_${month.slice(0, 4)}_${month.slice(5, 7)}`;

interface ReportContext {
  loaded: LoadedBudget;
  from: string;
  to: string;
  columns: BudgetReportColumns;
  accounts: Map<number, AccountInfo>;
  groups: ColumnDef[];
  /** Column key of a month, or null when the month is outside the report. */
  columnOfMonth: (month: string) => string | null;
  subdivisionNames: Map<number, string>;
}

/**
 * Evenbooks M7.4c: Budget overview and Budget vs. actuals (Business overview).
 * Actuals use the C3 ledger reader with the P&L's filters, so the Actual
 * column equals the Profit and Loss (and P&L by Class/Location/Customer) for
 * the same period and basis.
 */
@Injectable()
export class ObBudgetReportsService {
  constructor(
    private readonly budgets: ObBudgetsService,
    private readonly basisService: AccountingBasisService,
    @Inject(ObBudgetLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObBudgetLine>,
  ) {}

  private async context(
    q: BudgetReportQueryDto,
    ability: AbilityLike | undefined,
  ): Promise<ReportContext> {
    const loaded = await this.budgets.load(q.budgetId);
    const { budget, settings } = loaded;
    // A customer-subdivided budget holds per-customer amounts and names.
    assertSubdivisionAllowed(ability, settings.subdivideBy);
    const budgetFrom = isoDay(budget.fromDate);
    const budgetTo = isoDay(budget.toDate);
    // The report never runs outside the budget's fiscal year.
    const from =
      q.fromDate && q.fromDate > budgetFrom
        ? q.fromDate.slice(0, 10)
        : budgetFrom;
    const to =
      q.toDate && q.toDate < budgetTo ? q.toDate.slice(0, 10) : budgetTo;
    let columns: BudgetReportColumns = q.columns ?? 'total';
    if (columns === 'subdivision' && settings.subdivideBy === 'none')
      columns = 'total';
    const inRange = (month: string) => month >= monthOf(from) && month <= to;
    const accounts = await this.budgets.pnlAccounts();
    const subdivisionNames = new Map(
      (await this.budgets.subdivisions(settings.subdivideBy)).map((s) => [
        s.id,
        s.name,
      ]),
    );

    let groups: ColumnDef[] = [];
    let columnOfMonth: (month: string) => string | null = (m) =>
      inRange(m) ? HIDDEN : null;
    if (columns === 'months' || columns === 'quarters') {
      const periods = budgetPeriods(
        budgetFrom,
        columns === 'months' ? 'month' : 'quarter',
      )
        .map((p) => ({ ...p, months: p.months.filter(inRange) }))
        .filter((p) => p.months.length);
      const byMonth = new Map<string, string>();
      groups = periods.map((p) => {
        const key = monthKey(p.key).replace(
          'm_',
          columns === 'months' ? 'm_' : 'q_',
        );
        p.months.forEach((m) => byMonth.set(m, key));
        return { key, label: p.label };
      });
      columnOfMonth = (m) => byMonth.get(m) ?? null;
    }
    return {
      loaded,
      from,
      to,
      columns,
      accounts,
      groups,
      columnOfMonth,
      subdivisionNames,
    };
  }

  private async budgetSums(ctx: ReportContext): Promise<AccountColumnSums> {
    const lines = await this.lineModel()
      .query()
      .where({ budgetId: ctx.loaded.budget.id });
    const sums: AccountColumnSums = new Map();
    lines.forEach((line) => {
      if (!ctx.accounts.has(line.accountId)) return;
      const byMonth = ctx.columnOfMonth(monthOf(isoDay(line.month)));
      if (!byMonth) return;
      const key =
        ctx.columns === 'subdivision' ? `s_${line.subdivisionId}` : byMonth;
      const inner = sums.get(line.accountId) ?? new Map<string, Milli>();
      inner.set(key, (inner.get(key) ?? ZERO) + toMilli(line.amount));
      sums.set(line.accountId, inner);
    });
    return sums;
  }

  /** Subdivision columns: every option/customer with a budget or an actual, then Not specified. */
  private subdivisionGroups(
    ctx: ReportContext,
    keys: Set<string>,
  ): ColumnDef[] {
    const groups = [...keys]
      .filter((k) => k !== NOT_SPECIFIED)
      .map((k) => ({
        key: k,
        label: ctx.subdivisionNames.get(Number(k.slice(2))) ?? `#${k.slice(2)}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return [...groups, { key: NOT_SPECIFIED, label: 'Not specified' }];
  }

  private header(ctx: ReportContext, basis?: Basis) {
    const { budget, settings } = ctx.loaded;
    return {
      budgetId: budget.id,
      budgetName: budget.name,
      fromDate: ctx.from,
      toDate: ctx.to,
      columns: ctx.columns,
      subdivideBy: settings.subdivideBy,
      ...(basis ? { basis } : {}),
    };
  }

  private static keysOf(sums: AccountColumnSums, into = new Set<string>()) {
    sums.forEach((inner) => inner.forEach((_, k) => into.add(k)));
    return into;
  }

  public async overview(
    q: BudgetReportQueryDto,
    ability: AbilityLike | undefined,
  ) {
    const ctx = await this.context(q, ability);
    const sums = await this.budgetSums(ctx);
    const groups =
      ctx.columns === 'subdivision'
        ? this.subdivisionGroups(ctx, ObBudgetReportsService.keysOf(sums))
        : ctx.groups;
    const built = buildBudgetOverview([...ctx.accounts.values()], sums, groups);
    return {
      title: 'Budget Overview',
      query: this.header(ctx),
      columns: built.columns,
      rows: built.rows,
      totals: { netIncome: rowTotal(built.rows, 'NET_INCOME') },
    };
  }

  public async budgetVsActuals(
    q: BudgetReportQueryDto,
    ability: AbilityLike | undefined,
  ) {
    const ctx = await this.context(q, ability);
    const basis = (await this.basisService.resolve(q.basis as any)) as Basis;
    const budgetSums = await this.budgetSums(ctx);
    const subdivideBy =
      ctx.columns === 'subdivision' ? ctx.loaded.settings.subdivideBy : 'none';
    const parts = await this.budgets.actualsBySubdivision(
      { from: ctx.from, to: ctx.to },
      basis,
      subdivideBy,
      [...ctx.accounts.keys()],
    );
    const tagged: Array<LedgerRow & { column: string }> = [];
    parts.forEach(({ key, rows }) =>
      rows.forEach((r) => {
        const byMonth = ctx.columnOfMonth(monthOf(r.date));
        if (!byMonth) return;
        tagged.push({
          ...r,
          column: ctx.columns === 'subdivision' ? `s_${key}` : byMonth,
        });
      }),
    );
    const actualSums = sumByAccountAndColumn(
      tagged,
      ctx.accounts,
      (r) => (r as LedgerRow & { column: string }).column,
    );
    const groups =
      ctx.columns === 'subdivision'
        ? this.subdivisionGroups(
            ctx,
            ObBudgetReportsService.keysOf(
              actualSums,
              ObBudgetReportsService.keysOf(budgetSums),
            ),
          )
        : ctx.groups;
    const built = buildBudgetVsActuals(
      [...ctx.accounts.values()],
      budgetSums,
      actualSums,
      groups,
    );
    const columns: BudgetReportColumn[] = built.columns;
    return {
      title: 'Budget vs. Actuals',
      query: this.header(ctx, basis),
      columns,
      rows: built.rows,
      totals: {
        budgetNetIncome: rowTotal(built.rows, 'NET_INCOME', 'total__budget'),
        actualNetIncome: rowTotal(built.rows, 'NET_INCOME', 'total__actual'),
        overBudget: milliToNumber(
          toMilli(rowTotal(built.rows, 'NET_INCOME', 'total__actual')) -
            toMilli(rowTotal(built.rows, 'NET_INCOME', 'total__budget')),
        ),
      },
    };
  }
}
