import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import { ObEmployee } from './models/ObEmployee.model';
import { ObCostRate } from './models/ObCostRate.model';
import { ObTimeActivity } from '../Time/models/ObTimeActivity.model';
import {
  ProjectError,
  limitEmployeeFields,
  projectError,
} from './projects.utils';
import {
  CostRatesDto,
  EmployeeDto,
  EmployeesQueryDto,
} from './dtos/Projects.dto';

const isDuplicate = (e: any) =>
  e?.code === 'ER_DUP_ENTRY' ||
  e?.nativeError?.code === 'ER_DUP_ENTRY' ||
  e?.name === 'UniqueViolationError';

/** Evenbooks M7.2: employees (Team hub) and effective-dated labor cost rates. */
@Injectable()
export class EmployeesService {
  constructor(
    private readonly uow: UnitOfWork,
    @Inject(ObEmployee.name)
    private readonly employeeModel: TenantModelProxy<typeof ObEmployee>,
    @Inject(ObCostRate.name)
    private readonly costRateModel: TenantModelProxy<typeof ObCostRate>,
    @Inject(ObTimeActivity.name)
    private readonly timeModel: TenantModelProxy<typeof ObTimeActivity>,
    @Inject(Vendor.name)
    private readonly vendorModel: TenantModelProxy<typeof Vendor>,
  ) {}

  private serialize(e: ObEmployee) {
    return {
      id: e.id,
      displayName: e.displayName,
      firstName: e.firstName ?? null,
      lastName: e.lastName ?? null,
      email: e.email ?? null,
      phone: e.phone ?? null,
      active: Boolean(e.active),
      defaultBillRate:
        e.defaultBillRate === null || e.defaultBillRate === undefined
          ? null
          : Number(e.defaultBillRate),
      notes: e.notes ?? null,
    };
  }

  /** `full` = the caller may manage employees; otherwise only the minimal shape. */
  private shape(e: ObEmployee, full: boolean) {
    const s = this.serialize(e);
    return full ? s : limitEmployeeFields(s);
  }

  public async getList(q: EmployeesQueryDto, full = true) {
    const status = q.status || 'active';
    const rows = await this.employeeModel()
      .query()
      .onBuild((b) => {
        if (status === 'active') b.where('active', true);
        if (status === 'inactive') b.where('active', false);
      })
      .orderBy('display_name');
    return { data: rows.map((r) => this.shape(r, full)) };
  }

  public async getOne(id: number, full = true) {
    const e = await this.employeeModel().query().findById(id);
    if (!e) throw projectError(ProjectError.EMPLOYEE_NOT_FOUND);
    return this.shape(e, full);
  }

  private values(dto: EmployeeDto) {
    return {
      displayName: dto.displayName.trim(),
      firstName: dto.firstName ?? null,
      lastName: dto.lastName ?? null,
      email: dto.email ?? null,
      phone: dto.phone ?? null,
      defaultBillRate: dto.defaultBillRate ?? null,
      notes: dto.notes ?? null,
    };
  }

  public async create(dto: EmployeeDto) {
    try {
      const e = await this.employeeModel()
        .query()
        .insert({ ...this.values(dto), active: true } as any);
      return this.getOne(e.id);
    } catch (err) {
      if (isDuplicate(err))
        throw projectError(ProjectError.EMPLOYEE_NAME_TAKEN);
      throw err;
    }
  }

  public async edit(id: number, dto: EmployeeDto) {
    await this.getOne(id);
    try {
      await this.employeeModel()
        .query()
        .patchAndFetchById(id, this.values(dto) as any);
    } catch (err) {
      if (isDuplicate(err))
        throw projectError(ProjectError.EMPLOYEE_NAME_TAKEN);
      throw err;
    }
    return this.getOne(id);
  }

  public async setActive(id: number, active: boolean) {
    await this.getOne(id);
    await this.employeeModel()
      .query()
      .patchAndFetchById(id, { active } as any);
    return this.getOne(id);
  }

  /** Employees are never hard-deleted once time references them. */
  public async delete(id: number) {
    await this.getOne(id);
    const used = await this.timeModel()
      .query()
      .where('worker_type', 'employee')
      .where('worker_id', id)
      .first();
    if (used) throw projectError(ProjectError.EMPLOYEE_IN_USE);
    await this.uow.withTransaction(async (trx) => {
      await this.costRateModel()
        .query(trx)
        .where('worker_type', 'employee')
        .where('worker_id', id)
        .delete();
      await this.employeeModel().query(trx).deleteById(id);
    });
    return { id, deleted: true };
  }

  /** Throws unless the worker exists (employee row or vendor contact). */
  public async assertWorker(workerType: string, workerId: number) {
    const found =
      workerType === 'employee'
        ? await this.employeeModel().query().findById(workerId)
        : workerType === 'vendor'
          ? await this.vendorModel().query().findById(workerId)
          : null;
    if (!found) throw projectError(ProjectError.WORKER_NOT_FOUND);
    return found;
  }

  public async getCostRates(workerType: string, workerId: number) {
    await this.assertWorker(workerType, workerId);
    const rows = await this.costRateModel()
      .query()
      .where('worker_type', workerType)
      .where('worker_id', workerId)
      .orderBy('effective_from');
    return {
      workerType,
      workerId,
      rates: rows.map((r) => ({
        costRate: Number(r.costRate),
        effectiveFrom: moment(r.effectiveFrom).format('YYYY-MM-DD'),
      })),
    };
  }

  /**
   * Replaces the worker's effective-dated cost rates. Saved time keeps the rate it
   * snapshotted, so past profitability never changes here.
   */
  public async putCostRates(
    workerType: string,
    workerId: number,
    dto: CostRatesDto,
  ) {
    // Decision Q3: vendor labor reaches projects through bills/expenses, never time × rate.
    if (workerType !== 'employee') {
      throw projectError(ProjectError.COST_RATE_EMPLOYEES_ONLY);
    }
    await this.assertWorker(workerType, workerId);
    const dates = dto.rates.map((r) =>
      moment(r.effectiveFrom).format('YYYY-MM-DD'),
    );
    if (new Set(dates).size !== dates.length) {
      throw projectError(ProjectError.COST_RATE_DUPLICATE_DATE);
    }
    await this.uow.withTransaction(async (trx) => {
      await this.costRateModel()
        .query(trx)
        .where('worker_type', workerType)
        .where('worker_id', workerId)
        .delete();
      for (let i = 0; i < dto.rates.length; i += 1) {
        await this.costRateModel()
          .query(trx)
          .insert({
            workerType,
            workerId,
            costRate: dto.rates[i].costRate,
            effectiveFrom: dates[i],
          } as any);
      }
    });
    return this.getCostRates(workerType, workerId);
  }
}
