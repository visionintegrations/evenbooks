import {
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { CustomFieldDocumentGate } from './CustomFieldDocumentGate';
import { ObCustomField } from './models/ObCustomField.model';
import { ObCustomFieldTarget } from './models/ObCustomFieldTarget.model';
import { ObCustomFieldValue } from './models/ObCustomFieldValue.model';
import {
  CUSTOM_FIELD_ERROR_MESSAGES,
  CustomFieldEntityType,
  CustomFieldError,
  CustomFieldInput,
  ValueInput,
  canAccessValues,
  checkActiveLimit,
  checkTypeLock,
  isEntityType,
  planValueWrites,
  presentValue,
  validateCustomFieldInput,
} from './customFields.utils';

type AbilityLike = { can: (action: string, subject: string) => boolean };

/** Where each entity type lives, to check that a record exists before writing values. */
const ENTITY_TABLES: Record<
  CustomFieldEntityType,
  { table: string; where?: Record<string, string> }
> = {
  Customer: { table: 'contacts', where: { contact_service: 'customer' } },
  Vendor: { table: 'contacts', where: { contact_service: 'vendor' } },
  Item: { table: 'items' },
  SaleInvoice: { table: 'sales_invoices' },
  SaleEstimate: { table: 'sales_estimates' },
  SaleReceipt: { table: 'sales_receipts' },
  CreditNote: { table: 'credit_notes' },
  Bill: { table: 'bills' },
  Expense: { table: 'expenses_transactions' },
  VendorCredit: { table: 'vendor_credits' },
};

const isDuplicate = (err: any) =>
  err?.name === 'UniqueViolationError' ||
  err?.code === 'ER_DUP_ENTRY' ||
  err?.nativeError?.code === 'ER_DUP_ENTRY';

const fail = (
  code: CustomFieldError,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
  payload?: unknown,
) => new ServiceError(code, CUSTOM_FIELD_ERROR_MESSAGES[code], payload, status);

/**
 * Evenbooks M7.4a: custom field definitions and their values on customers, vendors, products and
 * sales/purchase forms. Non-posting: nothing here touches the ledger.
 */
@Injectable()
export class CustomFieldsService {
  constructor(
    @Inject(ObCustomField.name)
    private readonly fieldModel: TenantModelProxy<typeof ObCustomField>,
    @Inject(ObCustomFieldTarget.name)
    private readonly targetModel: TenantModelProxy<typeof ObCustomFieldTarget>,
    @Inject(ObCustomFieldValue.name)
    private readonly valueModel: TenantModelProxy<typeof ObCustomFieldValue>,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly uow: UnitOfWork,
    private readonly documentGate: CustomFieldDocumentGate,
    private readonly cls: ClsService,
  ) {}

  /** All fields with their targets and whether any record has a value (type locked). */
  public async list() {
    const [fields, targets, counts] = await Promise.all([
      this.fieldModel()
        .query()
        .orderBy([{ column: 'sortOrder' }, 'id']),
      this.targetModel().query(),
      this.valueModel()
        .query()
        .select('fieldId')
        .count('* as n')
        .groupBy('fieldId'),
    ]);
    const used = new Map(
      (counts as any[]).map((c) => [Number(c.fieldId), Number(c.n)]),
    );
    return fields.map((f) => this.present(f, targets, used.get(f.id) ?? 0));
  }

  public async get(id: number) {
    const field = await this.fieldModel().query().findById(id);
    if (!field) throw fail('CUSTOM_FIELD_NOT_FOUND', HttpStatus.NOT_FOUND);
    return field;
  }

  public async getPresented(id: number) {
    const field = await this.get(id);
    const targets = await this.targetModel().query().where('fieldId', id);
    return this.present(field, targets, await this.valueCount(id));
  }

  public async create(input: CustomFieldInput) {
    const res = validateCustomFieldInput(input);
    if ('error' in res) throw fail(res.error);
    const v = res.value;
    const id = await this.uow.withTransaction(async (trx) => {
      await this.assertActiveSlot(trx);
      await this.assertNameFree(v.name!, undefined, trx);
      const max = (await this.fieldModel()
        .query(trx)
        .max('sortOrder as m')
        .first()) as any;
      try {
        const field = await this.fieldModel()
          .query(trx)
          .insert({
            name: v.name,
            activeName: v.name,
            dataType: v.dataType,
            options: v.options ?? [],
            active: true,
            sortOrder: Number(max?.m ?? 0) + 1,
            createdBy: this.cls.get('userId') ?? null,
          });
        await this.writeTargets(field.id, v.targets ?? [], trx);
        return field.id;
      } catch (err) {
        if (isDuplicate(err)) throw fail('CUSTOM_FIELD_NAME_TAKEN');
        throw err;
      }
    });
    return this.getPresented(id);
  }

  public async edit(id: number, input: CustomFieldInput) {
    const field = await this.get(id);
    const res = validateCustomFieldInput(input, true, {
      dataType: field.dataType as any,
      options: field.options ?? [],
    });
    if ('error' in res) throw fail(res.error);
    const v = res.value;
    await this.uow.withTransaction(async (trx) => {
      const lock = checkTypeLock(
        field.dataType,
        v.dataType,
        await this.valueCount(id, trx),
      );
      if (lock) throw fail(lock);
      if (v.name && field.active) await this.assertNameFree(v.name, id, trx);
      const patch: Record<string, unknown> = {};
      if (v.name !== undefined) {
        patch.name = v.name;
        if (field.active) patch.activeName = v.name;
      }
      if (v.dataType !== undefined) patch.dataType = v.dataType;
      if (v.options !== undefined) patch.options = v.options;
      try {
        if (Object.keys(patch).length) {
          await this.fieldModel().query(trx).patchAndFetchById(id, patch);
        }
      } catch (err) {
        if (isDuplicate(err)) throw fail('CUSTOM_FIELD_NAME_TAKEN');
        throw err;
      }
      if (v.targets !== undefined) await this.writeTargets(id, v.targets, trx);
    });
    return this.getPresented(id);
  }

  /** Fields are never deleted: deactivating hides them from forms, old values stay readable. */
  public async deactivate(id: number) {
    await this.get(id);
    await this.fieldModel()
      .query()
      .patchAndFetchById(id, { active: false, activeName: null });
    return this.getPresented(id);
  }

  public async reactivate(id: number) {
    const field = await this.get(id);
    if (field.active) return this.getPresented(id);
    await this.uow.withTransaction(async (trx) => {
      await this.assertActiveSlot(trx);
      await this.assertNameFree(field.name, id, trx);
      try {
        await this.fieldModel()
          .query(trx)
          .patchAndFetchById(id, { active: true, activeName: field.name });
      } catch (err) {
        if (isDuplicate(err)) throw fail('CUSTOM_FIELD_NAME_TAKEN');
        throw err;
      }
    });
    return this.getPresented(id);
  }

  /**
   * The fields shown on one record: every active field used for its type (editable), plus any other
   * field that already has a value here (read only: inactive or no longer used for this type).
   */
  public async getValues(
    entityType: string,
    entityId: number,
    ability?: AbilityLike,
  ) {
    const type = this.assertAccess(entityType, ability, 'read');
    const [fields, targets, values] = await Promise.all([
      this.fieldModel()
        .query()
        .orderBy([{ column: 'sortOrder' }, 'id']),
      this.targetModel().query().where('entityType', type),
      this.valueModel().query().where({ entityType: type, entityId }),
    ]);
    const targetByField = new Map(targets.map((t) => [t.fieldId, t]));
    const valueByField = new Map(values.map((v) => [v.fieldId, v]));
    return {
      entity_type: type,
      entity_id: entityId,
      fields: fields
        .filter(
          (f) =>
            (f.active && targetByField.has(f.id)) || valueByField.has(f.id),
        )
        .map((f) => {
          const row = valueByField.get(f.id);
          return {
            field_id: f.id,
            name: f.name,
            data_type: f.dataType,
            options: f.options ?? [],
            print_on_form: targetByField.get(f.id)?.printOnForm === true,
            read_only: !(f.active && targetByField.has(f.id)),
            value: row ? presentValue(f.dataType, row) : null,
          };
        }),
    };
  }

  /** Bulk upsert of values on one record (only the fields listed change). */
  public async putValues(
    entityType: string,
    entityId: number,
    values: ValueInput[],
    ability?: AbilityLike,
  ) {
    const type = this.assertAccess(entityType, ability, 'write');
    // Documents are checked inside the write transaction (row lock, void, closing date).
    if (!this.documentGate.isGated(type)) {
      await this.assertEntityExists(type, entityId);
    }
    const ids = [...new Set(values.map((v) => Number(v.fieldId)))];
    const [fields, targets] = await Promise.all([
      ids.length
        ? this.fieldModel().query().whereIn('id', ids)
        : Promise.resolve([] as ObCustomField[]),
      this.targetModel().query().where('entityType', type),
    ]);
    const plan = planValueWrites(
      fields.map((f) => ({ ...f, active: !!f.active })),
      targets,
      type,
      values.map((v) => ({ fieldId: Number(v.fieldId), value: v.value })),
    );
    if ('error' in plan) {
      throw fail(plan.error, HttpStatus.BAD_REQUEST, {
        field_id: plan.fieldId,
      });
    }
    const { upserts, deletes } = plan.value;
    await this.uow.withTransaction(async (trx) => {
      await this.documentGate.assertWritable(type, entityId, trx);
      if (deletes.length) {
        await this.valueModel()
          .query(trx)
          .where({ entityType: type, entityId })
          .whereIn('fieldId', deletes)
          .delete();
      }
      for (const u of upserts) {
        const existing = await this.valueModel()
          .query(trx)
          .where({ entityType: type, entityId, fieldId: u.fieldId })
          .forUpdate()
          .first();
        const data = {
          valueText: u.valueText,
          valueNumber: u.valueNumber,
          valueDate: u.valueDate,
        };
        if (existing) {
          await this.valueModel()
            .query(trx)
            .patch({ ...data, updatedAt: new Date() } as any)
            .where('id', existing.id);
        } else {
          await this.valueModel()
            .query(trx)
            .insert({
              ...data,
              fieldId: u.fieldId,
              entityType: type,
              entityId,
            });
        }
      }
    });
    return this.getValues(type, entityId, ability);
  }

  /** Values for many records of one type (list columns): `{ [entityId]: { [fieldId]: value } }`. */
  public async listValues(
    entityType: string,
    ids: number[],
    ability?: AbilityLike,
  ) {
    const type = this.assertAccess(entityType, ability, 'read');
    const unique = [
      ...new Set(ids.filter((n) => Number.isInteger(n) && n > 0)),
    ].slice(0, 1000);
    if (!unique.length) return { entity_type: type, values: {} };
    const [rows, fields] = await Promise.all([
      this.valueModel()
        .query()
        .where('entityType', type)
        .whereIn('entityId', unique),
      this.fieldModel().query(),
    ]);
    const typeOf = new Map(fields.map((f) => [f.id, f.dataType]));
    const values: Record<number, Record<number, string | null>> = {};
    for (const r of rows) {
      (values[r.entityId] ??= {})[r.fieldId] = presentValue(
        typeOf.get(r.fieldId) ?? 'text',
        r,
      );
    }
    return { entity_type: type, values };
  }

  /** Called when a record is deleted (drafts only for posted documents): its values go with it. */
  public deleteValuesFor(
    entityType: CustomFieldEntityType,
    entityId: number,
    trx?: Knex.Transaction,
  ) {
    return this.valueModel()
      .query(trx)
      .where({ entityType, entityId })
      .delete();
  }

  private present(
    f: ObCustomField,
    targets: ObCustomFieldTarget[],
    valueCount: number,
  ) {
    return {
      id: f.id,
      name: f.name,
      data_type: f.dataType,
      options: f.options ?? [],
      active: !!f.active,
      sort_order: f.sortOrder,
      type_locked: valueCount > 0,
      targets: targets
        .filter((t) => t.fieldId === f.id)
        .map((t) => ({
          entity_type: t.entityType,
          print_on_form: !!t.printOnForm,
        })),
      created_at: f.createdAt,
      updated_at: f.updatedAt,
    };
  }

  private async valueCount(fieldId: number, trx?: Knex.Transaction) {
    const row = (await this.valueModel()
      .query(trx)
      .where('fieldId', fieldId)
      .count('* as n')
      .first()) as any;
    return Number(row?.n ?? 0);
  }

  private async writeTargets(
    fieldId: number,
    targets: { entityType: string; printOnForm: boolean }[],
    trx: Knex.Transaction,
  ) {
    await this.targetModel().query(trx).where('fieldId', fieldId).delete();
    for (const t of targets) {
      await this.targetModel().query(trx).insert({
        fieldId,
        entityType: t.entityType,
        printOnForm: t.printOnForm,
      });
    }
  }

  private async assertActiveSlot(trx: Knex.Transaction) {
    const row = (await this.fieldModel()
      .query(trx)
      .where('active', true)
      .forUpdate()
      .count('* as n')
      .first()) as any;
    const err = checkActiveLimit(Number(row?.n ?? 0));
    if (err) throw fail(err);
  }

  private async assertNameFree(
    name: string,
    exceptId: number | undefined,
    trx: Knex.Transaction,
  ) {
    const q = this.fieldModel()
      .query(trx)
      .where('active', true)
      .whereRaw('LOWER(name) = ?', [name.toLowerCase()]);
    if (exceptId) q.whereNot('id', exceptId);
    if (await q.first()) throw fail('CUSTOM_FIELD_NAME_TAKEN');
  }

  private assertAccess(
    entityType: string,
    ability: AbilityLike | undefined,
    mode: 'read' | 'write',
  ): CustomFieldEntityType {
    if (!isEntityType(entityType)) throw fail('CUSTOM_FIELD_NOT_APPLICABLE');
    if (!canAccessValues(ability, entityType, mode)) {
      throw new ForbiddenException(
        `You do not have permission to ${mode === 'read' ? 'view' : 'edit'} ${entityType} records.`,
      );
    }
    return entityType;
  }

  private async assertEntityExists(
    type: CustomFieldEntityType,
    entityId: number,
  ) {
    const { table, where } = ENTITY_TABLES[type];
    const q = this.tenantKnex()(table).where('id', entityId);
    if (where) q.where(where);
    if (!(await q.first('id'))) {
      throw fail('CUSTOM_FIELD_ENTITY_NOT_FOUND', HttpStatus.NOT_FOUND);
    }
  }
}
