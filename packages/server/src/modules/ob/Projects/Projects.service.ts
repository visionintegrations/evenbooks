import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { Customer } from '@/modules/Customers/models/Customer';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { ObProject } from './models/ObProject.model';
import { ProjectError, canTransition, projectError } from './projects.utils';
import {
  ProjectDto,
  ProjectSettingsDto,
  ProjectsQueryDto,
} from './dtos/Projects.dto';

export const PROJECT_SETTINGS_GROUP = 'ob_projects';

const day = (v: unknown) => (v ? moment(v as any).format('YYYY-MM-DD') : null);

const isDuplicate = (e: any) =>
  e?.code === 'ER_DUP_ENTRY' ||
  e?.nativeError?.code === 'ER_DUP_ENTRY' ||
  e?.name === 'UniqueViolationError';

/**
 * Tables whose rows tag a project. A project with any of them is never deleted
 * (it is set to Canceled instead).
 */
const PROJECT_LINK_TABLES = [
  'accountsTransactions',
  'salesInvoices',
  'bills',
  'itemsEntries',
  'expenseTransactionCategories',
  'manualJournalsEntries',
  'obTimeActivities',
];

/** Evenbooks M7.2: projects (non-posting records that tag transactions). */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    @Inject(ObProject.name)
    private readonly projectModel: TenantModelProxy<typeof ObProject>,
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: () => Promise<SettingsStore>,
  ) {}

  public serialize(p: ObProject, customerName?: string | null) {
    return {
      id: p.id,
      name: p.name,
      customerId: p.contactId,
      customerName: customerName ?? null,
      status: p.status || 'in_progress',
      startDate: day(p.startDate),
      endDate: day(p.deadline),
      description: p.description ?? null,
      costEstimate:
        p.costEstimate === null || p.costEstimate === undefined
          ? null
          : Number(p.costEstimate),
      completedAt: p.completedAt ?? null,
      createdAt: p.createdAt ?? null,
    };
  }

  private async customerNames(ids: number[]) {
    if (!ids.length) return new Map<number, string>();
    const rows = await this.customerModel()
      .query()
      .whereIn('id', [...new Set(ids)]);
    return new Map(rows.map((c: any) => [c.id, c.displayName]));
  }

  public async getList(q: ProjectsQueryDto) {
    const rows = await this.projectModel()
      .query()
      .onBuild((b) => {
        if (q.customerId) b.where('contact_id', q.customerId);
        if (q.status && q.status !== 'all') b.where('status', q.status);
        if (q.search) b.where('name', 'like', `%${q.search.trim()}%`);
      })
      .orderBy('name');
    const names = await this.customerNames(rows.map((r) => r.contactId));
    return { data: rows.map((r) => this.serialize(r, names.get(r.contactId))) };
  }

  public async findOrFail(id: number, trx?: Knex.Transaction) {
    const p = await this.projectModel().query(trx).findById(id);
    if (!p) throw projectError(ProjectError.PROJECT_NOT_FOUND);
    return p;
  }

  public async getOne(id: number) {
    const p = await this.findOrFail(id);
    const names = await this.customerNames([p.contactId]);
    return this.serialize(p, names.get(p.contactId));
  }

  private async prepare(dto: ProjectDto) {
    const name = (dto.name || '').trim();
    if (!name) throw projectError(ProjectError.PROJECT_NAME_REQUIRED);
    const customer = dto.customerId
      ? await this.customerModel().query().findById(dto.customerId)
      : null;
    if (!customer || !(customer as any).active) {
      throw projectError(ProjectError.PROJECT_CUSTOMER_REQUIRED);
    }
    const startDate = day(dto.startDate);
    const deadline = day(dto.endDate);
    if (startDate && deadline && deadline < startDate) {
      throw projectError(ProjectError.PROJECT_DATES_INVALID);
    }
    return {
      name,
      contactId: dto.customerId,
      startDate,
      deadline,
      description: dto.description ?? null,
      costEstimate: dto.costEstimate ?? null,
    };
  }

  private async assertNameFree(
    contactId: number,
    name: string,
    excludeId?: number,
  ) {
    const taken = await this.projectModel()
      .query()
      .where('contact_id', contactId)
      .where('name', name)
      .onBuild((b) => {
        if (excludeId) b.whereNot('id', excludeId);
      })
      .first();
    if (taken) throw projectError(ProjectError.PROJECT_NAME_TAKEN);
  }

  public async create(dto: ProjectDto) {
    const values = await this.prepare(dto);
    await this.assertNameFree(values.contactId, values.name);
    let id: number;
    try {
      id = await this.uow.withTransaction(async (trx) => {
        const p = await this.projectModel()
          .query(trx)
          .insert({
            ...values,
            status: 'in_progress',
            createdBy: this.cls.get('userId') ?? null,
          } as any);
        await this.eventEmitter.emitAsync(events.project.onCreated, {
          projectId: p.id,
          trx,
        });
        return p.id;
      });
    } catch (e) {
      if (isDuplicate(e)) throw projectError(ProjectError.PROJECT_NAME_TAKEN);
      throw e;
    }
    return this.getOne(id);
  }

  public async edit(id: number, dto: ProjectDto) {
    const values = await this.prepare(dto);
    await this.findOrFail(id);
    await this.assertNameFree(values.contactId, values.name, id);
    try {
      await this.uow.withTransaction(async (trx) => {
        // The row lock makes a document being tagged with the project (the tag
        // subscriber takes a share lock) finish first, so the link check sees it.
        const current = await this.projectModel()
          .query(trx)
          .findById(id)
          .forUpdate();
        if (!current) throw projectError(ProjectError.PROJECT_NOT_FOUND);
        if (Number(current.contactId) !== Number(values.contactId)) {
          // Moving a project to another customer would break the tags on its documents.
          if (await this.hasLinks(id, trx)) {
            throw projectError(ProjectError.PROJECT_HAS_TRANSACTIONS);
          }
        }
        await this.projectModel()
          .query(trx)
          .patchAndFetchById(id, values as any);
      });
    } catch (e) {
      if (isDuplicate(e)) throw projectError(ProjectError.PROJECT_NAME_TAKEN);
      throw e;
    }
    await this.eventEmitter.emitAsync(events.project.onEdited, {
      projectId: id,
    });
    return this.getOne(id);
  }

  public async setStatus(id: number, status: string) {
    await this.uow.withTransaction(async (trx) => {
      const p = await this.projectModel().query(trx).findById(id).forUpdate();
      if (!p) throw projectError(ProjectError.PROJECT_NOT_FOUND);
      if (!canTransition(p.status, status)) {
        throw projectError(ProjectError.PROJECT_STATUS_INVALID, {
          from: p.status,
          to: status,
        });
      }
      await this.projectModel()
        .query(trx)
        .patchAndFetchById(id, {
          status,
          completedAt:
            status === 'completed'
              ? moment().format('YYYY-MM-DD HH:mm:ss')
              : null,
        } as any);
    });
    return this.getOne(id);
  }

  /** True when any transaction line, document or time entry is tagged with the project. */
  public async hasLinks(id: number, trx?: Knex.Transaction) {
    const knex = trx || this.tenantKnex();
    for (const table of PROJECT_LINK_TABLES) {
      const row = await knex(table).where('projectId', id).first('id');
      if (row) return true;
    }
    return false;
  }

  public async delete(id: number) {
    await this.uow.withTransaction(async (trx) => {
      const p = await this.projectModel().query(trx).findById(id).forUpdate();
      if (!p) throw projectError(ProjectError.PROJECT_NOT_FOUND);
      if (await this.hasLinks(id, trx)) {
        throw projectError(ProjectError.PROJECT_HAS_TRANSACTIONS);
      }
      await this.projectModel().query(trx).deleteById(id);
      await this.eventEmitter.emitAsync(events.project.onDeleted, {
        projectId: id,
        trx,
      });
    });
    return { id, deleted: true };
  }

  /* -------------------------------- settings ------------------------------- */

  public async getSettings() {
    const store = await this.settingsStore();
    const get = (key: string) =>
      store.get({ group: PROJECT_SETTINGS_GROUP, key });
    const bool = (v: unknown, dflt: boolean) =>
      v === undefined || v === null
        ? dflt
        : v === true || v === 'true' || v === 1 || v === '1';
    const week = Number(get('week_start'));
    return {
      projectsEnabled: bool(get('projects_enabled'), true),
      timeBillableByDefault: bool(get('time_billable_by_default'), false),
      weekStart: Number.isInteger(week) && week >= 0 && week <= 6 ? week : 0,
    };
  }

  public async editSettings(dto: ProjectSettingsDto) {
    const store = await this.settingsStore();
    const set = (key: string, value: unknown) =>
      store.set({ group: PROJECT_SETTINGS_GROUP, key, value });
    if (dto.projectsEnabled !== undefined)
      set('projects_enabled', dto.projectsEnabled);
    if (dto.timeBillableByDefault !== undefined)
      set('time_billable_by_default', dto.timeBillableByDefault);
    if (dto.weekStart !== undefined) set('week_start', dto.weekStart);
    await store.save();
    return this.getSettings();
  }
}
