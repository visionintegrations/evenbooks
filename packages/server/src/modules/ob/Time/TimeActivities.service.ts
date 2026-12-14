import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { Customer } from '@/modules/Customers/models/Customer';
import { Item } from '@/modules/Items/models/Item';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import { ObProject } from '../Projects/models/ObProject.model';
import { ObEmployee } from '../Projects/models/ObEmployee.model';
import { ObCostRate } from '../Projects/models/ObCostRate.model';
import { ProjectsService } from '../Projects/Projects.service';
import { ProjectError, projectError } from '../Projects/projects.utils';
import { assertTimesheetAbilities } from '../Projects/projects.abilities';

interface AbilityLike {
  can: (action: string, subject: string) => boolean;
}
import { ObTimeActivity } from './models/ObTimeActivity.model';
import {
  TimeError,
  billableAmountCents,
  billableHoursCenti,
  centsToNumber,
  diffTimesheet,
  effectiveCostRate,
  laborCostCents,
  lockedFieldsChanged,
  resolveMinutes,
  timeError,
  weekDatesOf,
} from './time.utils';
import {
  TimeActivitiesQueryDto,
  TimeActivityDto,
  TimeAttributesDto,
  TimesheetDto,
  TimesheetQueryDto,
} from './dtos/Time.dto';

const day = (v: unknown) => (v ? moment(v as any).format('YYYY-MM-DD') : null);
const SERVICE_TYPES = ['service', 'non-inventory'];

interface ResolvedAttributes {
  customerId: number | null;
  projectId: number | null;
  itemId: number | null;
  billable: boolean;
  billRate: number | string | null;
  description: string | null;
  trackingCategories: unknown[] | null;
}

/** Evenbooks M7.2: time activities and weekly timesheets (non-posting). */
@Injectable()
export class TimeActivitiesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly projects: ProjectsService,
    @Inject(ObTimeActivity.name)
    private readonly timeModel: TenantModelProxy<typeof ObTimeActivity>,
    @Inject(ObProject.name)
    private readonly projectModel: TenantModelProxy<typeof ObProject>,
    @Inject(ObEmployee.name)
    private readonly employeeModel: TenantModelProxy<typeof ObEmployee>,
    @Inject(ObCostRate.name)
    private readonly costRateModel: TenantModelProxy<typeof ObCostRate>,
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
    @Inject(Vendor.name)
    private readonly vendorModel: TenantModelProxy<typeof Vendor>,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
  ) {}

  public serialize(t: ObTimeActivity, canViewCosts: boolean) {
    const billable = Boolean(t.billable);
    return {
      id: t.id,
      workerType: t.workerType,
      workerId: t.workerId,
      date: day(t.date),
      customerId: t.customerId ?? null,
      projectId: t.projectId ?? null,
      itemId: t.itemId ?? null,
      description: t.description ?? null,
      minutes: t.minutes,
      startTime: t.startTime ?? null,
      endTime: t.endTime ?? null,
      breakMinutes: t.breakMinutes ?? null,
      billable,
      billRate:
        t.billRate === null || t.billRate === undefined
          ? null
          : Number(t.billRate),
      billableHours: centsToNumber(billableHoursCenti(t.minutes)),
      billableAmount: billable
        ? centsToNumber(billableAmountCents(t.minutes, t.billRate))
        : 0,
      ...(canViewCosts
        ? {
            costRate:
              t.costRate === null || t.costRate === undefined
                ? null
                : Number(t.costRate),
            laborCost:
              t.workerType === 'employee' && t.costRate != null
                ? centsToNumber(laborCostCents(t.minutes, t.costRate))
                : 0,
          }
        : {}),
      trackingCategories: t.trackingCategories ?? null,
      timesheetGroupId: t.timesheetGroupId ?? null,
      status: billable ? t.status : 'not_billable',
      invoiceId: t.invoiceId ?? null,
      invoiceLineIndex: t.invoiceLineIndex ?? null,
      billedAt: t.billedAt ?? null,
      updatedAt: t.updatedAt ?? null,
    };
  }

  public async getList(q: TimeActivitiesQueryDto, canViewCosts: boolean) {
    const page = q.page || 1;
    const pageSize = q.pageSize || 100;
    const result = await this.timeModel()
      .query()
      .onBuild((b) => {
        if (q.from) b.where('date', '>=', day(q.from));
        if (q.to) b.where('date', '<=', day(q.to));
        if (q.workerType) b.where('worker_type', q.workerType);
        if (q.workerId) b.where('worker_id', q.workerId);
        if (q.customerId) b.where('customer_id', q.customerId);
        if (q.projectId) b.where('project_id', q.projectId);
        if (q.billable !== undefined) b.where('billable', q.billable);
        if (q.status) b.where('billable', true).where('status', q.status);
        if (q.invoiceId) b.where('invoice_id', q.invoiceId);
      })
      .orderBy([
        { column: 'date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .page(page - 1, pageSize);
    return {
      data: result.results.map((t) => this.serialize(t, canViewCosts)),
      pagination: { page, pageSize, total: result.total },
    };
  }

  public async getOne(id: number, canViewCosts: boolean) {
    const t = await this.timeModel().query().findById(id);
    if (!t) throw timeError(TimeError.TIME_ACTIVITY_NOT_FOUND);
    return this.serialize(t, canViewCosts);
  }

  /* ------------------------------- validation ------------------------------ */

  private async assertWorker(workerType: string, workerId: number) {
    if (workerType === 'employee') {
      const e = await this.employeeModel().query().findById(workerId);
      if (!e) throw timeError(TimeError.TIME_WORKER_NOT_FOUND);
      return e;
    }
    const v = await this.vendorModel().query().findById(workerId);
    if (!v) throw timeError(TimeError.TIME_WORKER_NOT_FOUND);
    return null;
  }

  /**
   * Customer/project, service and billing fields. A project sets the customer; a canceled
   * project refuses new time (allowed when the entry already carried it).
   */
  private async resolveAttributes(
    dto: TimeAttributesDto,
    employee: ObEmployee | null,
    keepProjectId: number | null = null,
  ): Promise<ResolvedAttributes> {
    let customerId = dto.customerId ? Number(dto.customerId) : null;
    const projectId = dto.projectId ? Number(dto.projectId) : null;
    if (projectId) {
      const project = await this.projectModel().query().findById(projectId);
      if (!project) throw projectError(ProjectError.PROJECT_NOT_FOUND);
      if (project.status === 'canceled' && keepProjectId !== projectId) {
        throw projectError(ProjectError.PROJECT_NOT_ACTIVE);
      }
      if (customerId && customerId !== Number(project.contactId)) {
        throw timeError(TimeError.TIME_CUSTOMER_MISMATCH);
      }
      customerId = Number(project.contactId);
    } else if (customerId) {
      const customer = await this.customerModel().query().findById(customerId);
      if (!customer) throw timeError(TimeError.CUSTOMER_NOT_FOUND);
    }
    const itemId = dto.itemId ? Number(dto.itemId) : null;
    let item: Item | null = null;
    if (itemId) {
      item = (await this.itemModel().query().findById(itemId)) ?? null;
      if (!item) throw timeError(TimeError.ITEM_NOT_FOUND);
      if (!SERVICE_TYPES.includes(item.type) || !item.sellable) {
        throw timeError(TimeError.TIME_ITEM_NOT_SERVICE);
      }
    }
    const billable = Boolean(dto.billable);
    let billRate: number | string | null =
      dto.billRate === null || dto.billRate === undefined ? null : dto.billRate;
    if (billable) {
      if (!customerId) throw timeError(TimeError.TIME_CUSTOMER_REQUIRED);
      if (!itemId) throw timeError(TimeError.TIME_ITEM_NOT_SERVICE);
      if (billRate === null) {
        billRate =
          employee?.defaultBillRate ??
          (item && item.sellPrice !== null && item.sellPrice !== undefined
            ? item.sellPrice
            : null);
      }
      if (billRate === null || Number(billRate) < 0) {
        throw timeError(TimeError.TIME_RATE_REQUIRED);
      }
    }
    return {
      customerId,
      projectId,
      itemId,
      billable,
      billRate: billable ? billRate : null,
      description: dto.description?.trim() || null,
      trackingCategories: Array.isArray(dto.trackingCategories)
        ? dto.trackingCategories
        : null,
    };
  }

  /** Employee cost rate in effect on the date (snapshot); vendors carry none (decision Q3). */
  private async costRateOn(workerType: string, workerId: number, date: string) {
    if (workerType !== 'employee') return null;
    const rows = await this.costRateModel()
      .query()
      .where('worker_type', 'employee')
      .where('worker_id', workerId);
    return effectiveCostRate(rows, date);
  }

  private async buildRecord(
    dto: TimeActivityDto,
    keepProjectId?: number | null,
  ) {
    const employee = (await this.assertWorker(
      dto.workerType,
      dto.workerId,
    )) as ObEmployee | null;
    const duration = resolveMinutes(dto);
    const attributes = await this.resolveAttributes(
      dto,
      employee,
      keepProjectId ?? null,
    );
    const date = day(dto.date)!;
    return {
      workerType: dto.workerType,
      workerId: dto.workerId,
      date,
      ...duration,
      ...attributes,
      costRate: await this.costRateOn(dto.workerType, dto.workerId, date),
    };
  }

  public async create(dto: TimeActivityDto, canViewCosts: boolean) {
    const record = await this.buildRecord(dto);
    const t = await this.timeModel()
      .query()
      .insert({
        ...record,
        status: 'unbilled',
        createdBy: this.cls.get('userId') ?? null,
      } as any);
    return this.getOne(t.id, canViewCosts);
  }

  public async edit(id: number, dto: TimeActivityDto, canViewCosts: boolean) {
    const current = await this.timeModel().query().findById(id);
    if (!current) throw timeError(TimeError.TIME_ACTIVITY_NOT_FOUND);
    if (current.status === 'billed') {
      // AR6: a billed entry keeps everything the invoice line depends on.
      const next = {
        ...dto,
        date: day(dto.date),
        minutes: resolveMinutes(dto).minutes,
        billable: Boolean(dto.billable),
        billRate: dto.billRate ?? current.billRate,
        customerId: dto.customerId ?? current.customerId,
        projectId: dto.projectId ?? null,
        itemId: dto.itemId ?? null,
      };
      const changed = lockedFieldsChanged(current, next);
      if (changed.length) {
        throw timeError(TimeError.TIME_ACTIVITY_BILLED, { fields: changed });
      }
      await this.uow.withTransaction(async (trx) => {
        const row = await this.timeModel().query(trx).findById(id).forUpdate();
        if (row?.status !== 'billed') {
          throw timeError(TimeError.TIME_ACTIVITY_CHANGED);
        }
        await this.timeModel()
          .query(trx)
          .patchAndFetchById(id, {
            description: dto.description?.trim() || null,
          } as any);
      });
      return this.getOne(id, canViewCosts);
    }
    const record = await this.buildRecord(dto, current.projectId ?? null);
    // Keep the snapshotted cost rate unless the worker or date changed.
    if (
      current.workerType === record.workerType &&
      Number(current.workerId) === Number(record.workerId) &&
      day(current.date) === record.date
    ) {
      record.costRate = current.costRate as any;
    }
    await this.uow.withTransaction(async (trx) => {
      const row = await this.timeModel().query(trx).findById(id).forUpdate();
      if (!row) throw timeError(TimeError.TIME_ACTIVITY_NOT_FOUND);
      if (row.status === 'billed') {
        throw timeError(TimeError.TIME_ACTIVITY_BILLED);
      }
      await this.timeModel()
        .query(trx)
        .patchAndFetchById(id, record as any);
    });
    return this.getOne(id, canViewCosts);
  }

  public async delete(id: number) {
    await this.uow.withTransaction(async (trx) => {
      const row = await this.timeModel().query(trx).findById(id).forUpdate();
      if (!row) throw timeError(TimeError.TIME_ACTIVITY_NOT_FOUND);
      if (row.status === 'billed') {
        throw timeError(TimeError.TIME_ACTIVITY_BILLED);
      }
      await this.timeModel().query(trx).deleteById(id);
    });
    return { id, deleted: true };
  }

  /* -------------------------------- timesheet ------------------------------ */

  private async weekOf(weekOf: string) {
    const settings = await this.projects.getSettings();
    return weekDatesOf(day(weekOf)!, settings.weekStart);
  }

  private weekQuery(
    workerType: string,
    workerId: number,
    dates: string[],
    trx?: Knex.Transaction,
  ) {
    return this.timeModel()
      .query(trx)
      .where('worker_type', workerType)
      .where('worker_id', workerId)
      .where('date', '>=', dates[0])
      .where('date', '<=', dates[6]);
  }

  private static rowKey(t: ObTimeActivity) {
    return [
      t.timesheetGroupId || `single:${t.id}`,
      t.customerId || 0,
      t.projectId || 0,
      t.itemId || 0,
      t.billable ? 1 : 0,
      t.billRate ?? '',
      t.description ?? '',
    ].join('|');
  }

  /** The worker's week as rows (customer/project, service, billable, description) of day cells. */
  public async getTimesheet(q: TimesheetQueryDto, canViewCosts: boolean) {
    await this.assertWorker(q.workerType, q.workerId);
    const dates = await this.weekOf(q.weekOf);
    const entries = await this.weekQuery(
      q.workerType,
      q.workerId,
      dates,
    ).orderBy('id');
    const rows = new Map<string, any>();
    for (const t of entries) {
      const key = TimeActivitiesService.rowKey(t);
      const s = this.serialize(t, canViewCosts);
      const row = rows.get(key) || {
        timesheetGroupId: t.timesheetGroupId ?? null,
        customerId: s.customerId,
        projectId: s.projectId,
        itemId: s.itemId,
        billable: s.billable,
        billRate: s.billRate,
        description: s.description,
        trackingCategories: s.trackingCategories,
        cells: [] as any[],
        minutes: 0,
      };
      row.cells.push({
        id: t.id,
        date: s.date,
        minutes: t.minutes,
        status: s.status,
        invoiceId: s.invoiceId,
      });
      row.minutes += t.minutes;
      rows.set(key, row);
    }
    const dayTotals = dates.map((d) => ({
      date: d,
      minutes: entries
        .filter((t) => day(t.date) === d)
        .reduce((a, t) => a + t.minutes, 0),
    }));
    return {
      workerType: q.workerType,
      workerId: q.workerId,
      weekDates: dates,
      rows: [...rows.values()],
      dayTotals,
      totalMinutes: entries.reduce((a, t) => a + t.minutes, 0),
    };
  }

  /**
   * Saves a whole week in one transaction: upserts cells, deletes removed unbilled
   * cells. Billed cells may only keep their minutes and row fields (AR6).
   */
  public async putTimesheet(
    dto: TimesheetDto,
    canViewCosts: boolean,
    ability?: AbilityLike,
  ) {
    const employee = (await this.assertWorker(
      dto.workerType,
      dto.workerId,
    )) as ObEmployee | null;
    const dates = await this.weekOf(dto.weekOf);
    const existingAll = await this.weekQuery(
      dto.workerType,
      dto.workerId,
      dates,
    );
    const existingById = new Map(existingAll.map((t) => [t.id, t]));
    // Resolve each row once and flatten its cells.
    const cells: Array<{
      id?: number | null;
      date: string;
      minutes: number;
      attrs: ResolvedAttributes;
      groupId: string;
    }> = [];
    for (const row of dto.rows) {
      const keep = row.cells
        .map((c) => (c.id ? existingById.get(Number(c.id))?.projectId : null))
        .find((p) => p);
      const attrs = await this.resolveAttributes(
        row,
        employee,
        keep ? Number(keep) : null,
      );
      const savedGroup = row.cells
        .map((c) =>
          c.id ? existingById.get(Number(c.id))?.timesheetGroupId : null,
        )
        .find((g) => g);
      const groupId = savedGroup || randomUUID();
      for (const c of row.cells) {
        cells.push({
          id: c.id ?? null,
          date: day(c.date)!,
          minutes: Number(c.minutes || 0),
          attrs,
          groupId,
        });
      }
    }
    const rates = await this.costRateModel()
      .query()
      .where('worker_type', 'employee')
      .where('worker_id', dto.workerType === 'employee' ? dto.workerId : -1);
    const costRateOn = (date: string) =>
      dto.workerType === 'employee' ? effectiveCostRate(rates, date) : null;

    await this.uow.withTransaction(async (trx) => {
      const existing = await this.weekQuery(
        dto.workerType,
        dto.workerId,
        dates,
        trx,
      )
        .orderBy('id')
        .forUpdate();
      const plan = diffTimesheet(
        existing.map((e) => ({
          id: e.id,
          date: day(e.date)!,
          status: e.status,
          billable: e.billable,
        })),
        cells,
        dates,
      );
      // Inserts and deletes need Create / Delete, not only Edit.
      assertTimesheetAbilities(plan, ability);
      const byId = new Map(existing.map((e) => [e.id, e]));
      for (const id of plan.deletes) {
        await this.timeModel().query(trx).deleteById(id);
      }
      for (const cell of plan.updates) {
        const saved = byId.get(Number(cell.id))!;
        const duration = resolveMinutes({ minutes: cell.minutes });
        const next = {
          workerType: dto.workerType,
          workerId: dto.workerId,
          date: cell.date,
          minutes: duration.minutes,
          ...cell.attrs,
        };
        if (saved.status === 'billed') {
          const changed = lockedFieldsChanged(saved, next);
          if (changed.length) {
            throw timeError(TimeError.TIME_ACTIVITY_BILLED, {
              id: saved.id,
              fields: changed,
            });
          }
          await this.timeModel()
            .query(trx)
            .patchAndFetchById(saved.id, {
              description: cell.attrs.description,
            } as any);
          continue;
        }
        await this.timeModel()
          .query(trx)
          .patchAndFetchById(saved.id, {
            ...next,
            startTime: null,
            endTime: null,
            breakMinutes: null,
            timesheetGroupId: cell.groupId,
            costRate:
              day(saved.date) === cell.date
                ? saved.costRate
                : costRateOn(cell.date),
          } as any);
      }
      for (const cell of plan.inserts) {
        const duration = resolveMinutes({ minutes: cell.minutes });
        await this.timeModel()
          .query(trx)
          .insert({
            workerType: dto.workerType,
            workerId: dto.workerId,
            date: cell.date,
            ...duration,
            ...cell.attrs,
            costRate: costRateOn(cell.date),
            timesheetGroupId: cell.groupId,
            status: 'unbilled',
            createdBy: this.cls.get('userId') ?? null,
          } as any);
      }
    });
    return this.getTimesheet(dto, canViewCosts);
  }
}
