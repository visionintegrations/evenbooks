import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { AccountingBasisService } from '@/modules/FinancialStatements/common/AccountingBasisService';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Item } from '@/modules/Items/models/Item';
import { LedgerRowsReader } from '../Reports/LedgerRowsReader.service';
import { Basis } from '../Reports/report.types';
import { ObTimeActivity } from '../Time/models/ObTimeActivity.model';
import {
  billableAmountCents,
  billableHoursCenti,
  centsToNumber,
  laborCostCents,
} from '../Time/time.utils';
import { ObProject } from './models/ObProject.model';
import { ObEmployee } from './models/ObEmployee.model';
import {
  COST_TYPES,
  INCOME_TYPES,
  ProfitTotals,
  emptyTotals,
  serializeTotals,
  sumProjectGl,
} from './profitability';
import { ProjectError, projectError } from './projects.utils';
import {
  PeriodQueryDto,
  ProfitabilityQueryDto,
  TimeReportQueryDto,
} from './dtos/Projects.dto';

const day = (v: unknown) => (v ? moment(v as any).format('YYYY-MM-DD') : null);

/** Labor cost counts employee time only (decision Q3: vendor cost posts through bills). */
const laborMilli = (t: ObTimeActivity): bigint =>
  t.workerType === 'employee' && t.costRate !== null && t.costRate !== undefined
    ? laborCostCents(t.minutes, t.costRate) * 10n
    : 0n;

/**
 * Evenbooks M7.2: project profitability (income and costs in books from the GL, labor
 * cost from time, never posted), time activity and unbilled time reports.
 */
@Injectable()
export class ProjectReportsService {
  constructor(
    private readonly reader: LedgerRowsReader,
    private readonly basisService: AccountingBasisService,
    @Inject(ObProject.name)
    private readonly projectModel: TenantModelProxy<typeof ObProject>,
    @Inject(ObTimeActivity.name)
    private readonly timeModel: TenantModelProxy<typeof ObTimeActivity>,
    @Inject(ObEmployee.name)
    private readonly employeeModel: TenantModelProxy<typeof ObEmployee>,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
  ) {}

  private async period(q: PeriodQueryDto) {
    return {
      fromDate: day(q.fromDate) ?? undefined,
      toDate: day(q.toDate) ?? undefined,
      basis: (await this.basisService.resolve(q.basis as any)) as Basis,
    };
  }

  private async glTotals(
    p: { fromDate?: string; toDate?: string; basis: Basis },
    projectIds?: number[],
  ) {
    const accounts = await this.reader.accounts();
    const pnlIds = [...accounts.values()]
      .filter((a) => [...INCOME_TYPES, ...COST_TYPES].includes(a.accountType))
      .map((a) => a.id);
    const rows = await this.reader.read({
      fromDate: p.fromDate,
      toDate: p.toDate,
      basis: p.basis,
      accountIds: pnlIds,
      projectIds,
      dimension: null,
    });
    return sumProjectGl(
      rows.map((r) => ({
        projectId: r.projectId ?? null,
        accountId: r.accountId,
        debit: r.debit,
        credit: r.credit,
      })),
      accounts,
    );
  }

  private timeQuery(p: { fromDate?: string; toDate?: string }) {
    return this.timeModel()
      .query()
      .onBuild((b) => {
        if (p.fromDate) b.where('date', '>=', p.fromDate);
        if (p.toDate) b.where('date', '<=', p.toDate);
      });
  }

  /** Project overview tiles. Cost fields only with the Project:view-costs ability. */
  public async summary(id: number, q: PeriodQueryDto, canViewCosts: boolean) {
    const project = await this.projectModel().query().findById(id);
    if (!project) throw projectError(ProjectError.PROJECT_NOT_FOUND);
    const p = await this.period(q);
    const totals = (await this.glTotals(p, [id])).get(id) || emptyTotals();
    const time = await this.timeQuery(p).where('project_id', id);
    let minutes = 0;
    let unbilledCents = 0n;
    for (const t of time) {
      minutes += t.minutes;
      totals.laborCost += laborMilli(t);
      if (t.billable && t.status === 'unbilled') {
        unbilledCents += billableAmountCents(t.minutes, t.billRate);
      }
    }
    const s = serializeTotals(totals);
    return {
      projectId: id,
      fromDate: p.fromDate ?? null,
      toDate: p.toDate ?? null,
      basis: p.basis,
      income: s.income,
      ...(canViewCosts
        ? {
            costsInBooks: s.costsInBooks,
            laborCost: s.laborCost,
            totalCosts: s.totalCosts,
            profit: s.profit,
            marginPercent: s.marginPercent,
          }
        : {}),
      unbilledTimeAmount: centsToNumber(unbilledCents),
      hours: centsToNumber(billableHoursCenti(minutes)),
      laborCostNote: 'Labor cost is time × cost rate and is not in the books.',
    };
  }

  /**
   * Project profitability summary: one row per project, a "no project" row for
   * untagged income and costs, and a total that equals the P&L net income less labor.
   */
  public async profitability(q: ProfitabilityQueryDto) {
    const p = await this.period(q);
    const status = q.status || 'all';
    const projects = await this.projectModel()
      .query()
      .onBuild((b) => {
        if (status !== 'all') b.where('status', status);
      })
      .orderBy('name');
    const gl = await this.glTotals(p);
    const labor = new Map<number, bigint>();
    for (const t of await this.timeQuery(p).whereNotNull('project_id')) {
      const id = Number(t.projectId);
      labor.set(id, (labor.get(id) || 0n) + laborMilli(t));
    }
    const contacts = await this.contactModel()
      .query()
      .whereIn('id', [...new Set(projects.map((x) => x.contactId))]);
    const names = new Map(contacts.map((c: any) => [c.id, c.displayName]));
    const total: ProfitTotals = emptyTotals();
    const add = (t: ProfitTotals) => {
      total.income += t.income;
      total.costsInBooks += t.costsInBooks;
      total.laborCost += t.laborCost;
    };
    const rows = projects.map((proj) => {
      const t = { ...(gl.get(proj.id) || emptyTotals()) };
      t.laborCost = labor.get(proj.id) || 0n;
      add(t);
      return {
        projectId: proj.id,
        name: proj.name,
        customerId: proj.contactId,
        customerName: names.get(proj.contactId) ?? null,
        status: proj.status || 'in_progress',
        ...serializeTotals(t),
      };
    });
    // Rows of projects outside the status filter are left out; "no project" is only
    // meaningful (and only partitions the P&L) when every project is listed.
    let noProject: ReturnType<typeof serializeTotals> | null = null;
    if (status === 'all') {
      const t = gl.get(null) || emptyTotals();
      add(t);
      noProject = serializeTotals(t);
    }
    return {
      title: 'Project profitability summary',
      query: {
        fromDate: p.fromDate ?? null,
        toDate: p.toDate ?? null,
        basis: p.basis,
        status,
      },
      rows,
      noProject,
      totals: serializeTotals(total),
      laborCostNote: 'Labor cost is time × cost rate and is not in the books.',
    };
  }

  private async workerNames(rows: ObTimeActivity[]) {
    const emp = [
      ...new Set(
        rows.filter((r) => r.workerType === 'employee').map((r) => r.workerId),
      ),
    ];
    const ven = [
      ...new Set(
        rows.filter((r) => r.workerType === 'vendor').map((r) => r.workerId),
      ),
    ];
    const out = new Map<string, string>();
    if (emp.length) {
      for (const e of await this.employeeModel().query().whereIn('id', emp)) {
        out.set(`employee:${e.id}`, e.displayName);
      }
    }
    if (ven.length) {
      for (const v of await this.contactModel().query().whereIn('id', ven)) {
        out.set(`vendor:${v.id}`, (v as any).displayName);
      }
    }
    return out;
  }

  private async describeRows(rows: ObTimeActivity[], canViewCosts: boolean) {
    const workers = await this.workerNames(rows);
    const contactIds = [
      ...new Set(rows.map((r) => r.customerId).filter(Boolean)),
    ] as number[];
    const contacts = contactIds.length
      ? await this.contactModel().query().whereIn('id', contactIds)
      : [];
    const contactNames = new Map(
      contacts.map((c: any) => [c.id, c.displayName]),
    );
    const projectIds = [
      ...new Set(rows.map((r) => r.projectId).filter(Boolean)),
    ] as number[];
    const projects = projectIds.length
      ? await this.projectModel().query().whereIn('id', projectIds)
      : [];
    const projectNames = new Map(projects.map((x) => [x.id, x.name]));
    const itemIds = [
      ...new Set(rows.map((r) => r.itemId).filter(Boolean)),
    ] as number[];
    const items = itemIds.length
      ? await this.itemModel().query().whereIn('id', itemIds)
      : [];
    const itemNames = new Map(items.map((i) => [i.id, i.name]));
    return rows.map((t) => {
      const amount = t.billable
        ? billableAmountCents(t.minutes, t.billRate)
        : 0n;
      return {
        id: t.id,
        date: day(t.date),
        workerType: t.workerType,
        workerId: t.workerId,
        workerName: workers.get(`${t.workerType}:${t.workerId}`) ?? null,
        customerId: t.customerId ?? null,
        customerName: t.customerId
          ? (contactNames.get(t.customerId) ?? null)
          : null,
        projectId: t.projectId ?? null,
        projectName: t.projectId
          ? (projectNames.get(t.projectId) ?? null)
          : null,
        itemId: t.itemId ?? null,
        itemName: t.itemId ? (itemNames.get(t.itemId) ?? null) : null,
        description: t.description ?? null,
        minutes: t.minutes,
        hours: centsToNumber(billableHoursCenti(t.minutes)),
        billable: Boolean(t.billable),
        billRate: t.billable && t.billRate !== null ? Number(t.billRate) : null,
        amount: centsToNumber(amount),
        status: t.billable ? t.status : 'not_billable',
        invoiceId: t.invoiceId ?? null,
        ...(canViewCosts
          ? { laborCost: centsToNumber(laborMilli(t) / 10n) }
          : {}),
        amountCents: amount,
      };
    });
  }

  /** Time activities by employee detail / by customer detail. */
  public async timeActivities(q: TimeReportQueryDto, canViewCosts: boolean) {
    const p = {
      fromDate: day(q.fromDate) ?? undefined,
      toDate: day(q.toDate) ?? undefined,
    };
    const groupBy = q.groupBy || 'worker';
    const rows = await this.timeQuery(p)
      .onBuild((b) => {
        if (q.projectId) b.where('project_id', q.projectId);
      })
      .orderBy([
        { column: 'date', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);
    const described = await this.describeRows(rows, canViewCosts);
    const groups = new Map<string, any>();
    for (const r of described) {
      const key =
        groupBy === 'worker'
          ? `${r.workerType}:${r.workerId}`
          : `customer:${r.customerId ?? 0}`;
      const name =
        groupBy === 'worker'
          ? r.workerName
          : (r.customerName ?? 'Not specified');
      const g = groups.get(key) || {
        key,
        name,
        rows: [] as any[],
        minutes: 0,
        amountCents: 0n,
      };
      g.minutes += r.minutes;
      g.amountCents += r.amountCents;
      const { amountCents: _a, ...row } = r;
      g.rows.push(row);
      groups.set(key, g);
    }
    let minutes = 0;
    let cents = 0n;
    const out = [...groups.values()].map((g) => {
      minutes += g.minutes;
      cents += g.amountCents;
      return {
        key: g.key,
        name: g.name,
        rows: g.rows,
        totals: {
          minutes: g.minutes,
          hours: centsToNumber(billableHoursCenti(g.minutes)),
          amount: centsToNumber(g.amountCents),
        },
      };
    });
    return {
      title:
        groupBy === 'worker'
          ? 'Time activities by employee detail'
          : 'Time activities by customer detail',
      query: {
        fromDate: p.fromDate ?? null,
        toDate: p.toDate ?? null,
        groupBy,
      },
      groups: out,
      totals: {
        minutes,
        hours: centsToNumber(billableHoursCenti(minutes)),
        amount: centsToNumber(cents),
      },
    };
  }

  /** Billable, unbilled time by customer and project. */
  public async unbilledTime(q: TimeReportQueryDto) {
    const p = {
      fromDate: day(q.fromDate) ?? undefined,
      toDate: day(q.toDate) ?? undefined,
    };
    const rows = await this.timeQuery(p)
      .where('billable', true)
      .where('status', 'unbilled')
      .onBuild((b) => {
        if (q.projectId) b.where('project_id', q.projectId);
      })
      .orderBy([
        { column: 'customer_id', order: 'asc' },
        { column: 'date', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);
    const described = await this.describeRows(rows, false);
    const groups = new Map<string, any>();
    let cents = 0n;
    for (const r of described) {
      const key = `${r.customerId ?? 0}:${r.projectId ?? 0}`;
      const g = groups.get(key) || {
        customerId: r.customerId,
        customerName: r.customerName,
        projectId: r.projectId,
        projectName: r.projectName,
        rows: [] as any[],
        amountCents: 0n,
      };
      g.amountCents += r.amountCents;
      cents += r.amountCents;
      const { amountCents: _a, ...row } = r;
      g.rows.push(row);
      groups.set(key, g);
    }
    return {
      title: 'Unbilled time',
      query: { fromDate: p.fromDate ?? null, toDate: p.toDate ?? null },
      groups: [...groups.values()].map(({ amountCents, ...g }) => ({
        ...g,
        amount: centsToNumber(amountCents),
      })),
      totals: { amount: centsToNumber(cents) },
    };
  }
}
