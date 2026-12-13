import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { IsolationLevel } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import {
  OB_ENTITY_DEFS,
  OB_ENTITY_TYPES,
  ObEntityType,
  isObEntityType,
} from '../Search/ObEntityTypes';
import { ObExternalId } from './models/ObExternalId.model';

export const EXTERNAL_ID_MAX_LENGTH = 255;
export const SOURCE_MAX_LENGTH = 100;

const TABLE = 'obExternalIds';

export interface ExternalIdKey {
  entityType: ObEntityType;
  source: string;
  externalId: string;
}

/** What an upsert does with the engine: create (inside `trx`) or edit an existing record. */
export interface UpsertOperations {
  create: (trx: Knex.Transaction) => Promise<number>;
  edit: (entityId: number) => Promise<unknown>;
}

export interface UpsertResult extends ExternalIdKey {
  id: number;
  created: boolean;
}

export function validateEntityType(value: unknown): ObEntityType {
  if (!isObEntityType(value)) {
    throw new ServiceError(
      'ENTITY_TYPE_UNKNOWN',
      `Unknown entity type. Use one of: ${OB_ENTITY_TYPES.join(', ')}.`,
    );
  }
  return value;
}

/** Trims and checks the source and external id. Both are case-sensitive. */
export function normaliseKey(input: {
  entityType: unknown;
  source: unknown;
  externalId: unknown;
}): ExternalIdKey {
  const entityType = validateEntityType(input.entityType);
  const source = typeof input.source === 'string' ? input.source.trim() : '';
  const externalId =
    typeof input.externalId === 'string' || typeof input.externalId === 'number'
      ? String(input.externalId).trim()
      : '';
  if (!source || source.length > SOURCE_MAX_LENGTH) {
    throw new ServiceError(
      'EXTERNAL_SOURCE_INVALID',
      `source is required (1-${SOURCE_MAX_LENGTH} characters).`,
    );
  }
  if (!externalId || externalId.length > EXTERNAL_ID_MAX_LENGTH) {
    throw new ServiceError(
      'EXTERNAL_ID_INVALID',
      `external_id is required (1-${EXTERNAL_ID_MAX_LENGTH} characters).`,
    );
  }
  return { entityType, source, externalId };
}

const isDuplicateKeyError = (error: any) =>
  error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062;

const takenError = (key: ExternalIdKey) =>
  new ServiceError(
    'EXTERNAL_ID_TAKEN',
    `The ${key.source} id ${key.externalId} is already linked to another ${key.entityType}.`,
    key,
  );

/**
 * Evenbooks A6: stable external ids and upsert-by-external-id.
 * See docs/evenbooks/design/a6-search-integration.md.
 */
@Injectable()
export class ExternalIdsService {
  constructor(
    private readonly uow: UnitOfWork,

    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,

    @Inject(ObExternalId.name)
    private readonly externalIdModel: TenantModelProxy<typeof ObExternalId>,
  ) {}

  private db(trx?: Knex.Transaction) {
    return trx || this.tenantKnex();
  }

  /** True when the record exists (customers and vendors are both `contacts`). */
  public async entityExists(
    entityType: ObEntityType,
    entityId: number,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    const def = OB_ENTITY_DEFS[entityType];
    const query = this.db(trx)(def.table).where('id', entityId).first('id');
    if (def.contactService) query.where('contactService', def.contactService);
    return Boolean(await query);
  }

  private async assertEntityExists(
    entityType: ObEntityType,
    entityId: number,
    trx?: Knex.Transaction,
  ) {
    if (!(await this.entityExists(entityType, entityId, trx))) {
      throw new ServiceError(
        'ENTITY_NOT_FOUND',
        `The ${entityType} ${entityId} was not found.`,
        null,
        HttpStatus.NOT_FOUND,
      );
    }
  }

  /** Links a record to an external id, replacing its previous id for that source. */
  public async setExternalId(input: {
    entityType: unknown;
    entityId: number;
    source: unknown;
    externalId: unknown;
  }): Promise<ObExternalId> {
    const key = normaliseKey(input);
    const entityId = Number(input.entityId);
    await this.assertEntityExists(key.entityType, entityId);

    try {
      return await this.uow.withTransaction(
        async (trx) => {
          const holder = await this.externalIdModel()
            .query(trx)
            .where(key)
            .forUpdate()
            .first();
          if (holder && holder.entityId === entityId) return holder;
          if (holder) {
            // A link to a deleted record is stale and can be reassigned.
            if (await this.entityExists(key.entityType, holder.entityId, trx)) {
              throw takenError(key);
            }
            await holder.$query(trx).delete();
          }

          const existing = await this.externalIdModel()
            .query(trx)
            .where({ entityType: key.entityType, entityId, source: key.source })
            .forUpdate()
            .first();
          if (existing) {
            return existing
              .$query(trx)
              .patchAndFetch({ externalId: key.externalId });
          }
          return this.externalIdModel()
            .query(trx)
            .insertAndFetch({ ...key, entityId });
        },
        undefined,
        IsolationLevel.READ_COMMITTED,
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) throw takenError(key);
      throw error;
    }
  }

  /** Every external id of one record. */
  public listForEntity(entityType: unknown, entityId: number) {
    return this.externalIdModel()
      .query()
      .where({
        entityType: validateEntityType(entityType),
        entityId: Number(entityId),
      })
      .orderBy('source');
  }

  /** The record an external id points to. */
  public async lookup(input: {
    entityType: unknown;
    source: unknown;
    externalId: unknown;
  }): Promise<ObExternalId> {
    const key = normaliseKey(input);
    const row = await this.externalIdModel().query().where(key).first();
    if (!row || !(await this.entityExists(key.entityType, row.entityId))) {
      throw new ServiceError(
        'EXTERNAL_ID_NOT_FOUND',
        `No ${key.entityType} is linked to ${key.source} id ${key.externalId}.`,
        key,
        HttpStatus.NOT_FOUND,
      );
    }
    return row;
  }

  public async getById(id: number): Promise<ObExternalId> {
    const row = await this.externalIdModel().query().findById(id);
    if (!row) {
      throw new ServiceError(
        'EXTERNAL_ID_NOT_FOUND',
        'External id not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return row;
  }

  public async deleteById(id: number): Promise<void> {
    await this.externalIdModel().query().deleteById(id);
  }

  /** Drops the mappings of a deleted record (called from delete events, inside their trx). */
  public async removeForEntity(
    entityType: ObEntityType,
    entityId: number,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.db(trx)(TABLE).where({ entityType, entityId }).delete();
  }

  /**
   * Creates or edits the record linked to (type, source, external id).
   *
   * Optimistic, so a request never holds a pooled connection while it waits on another
   * request's lock (a pre-lock starved the 7-connection tenant pool under concurrency):
   * read the link; if it points to a live record, edit it. Otherwise create the record and
   * insert the link inside a savepoint. If a concurrent upsert inserted the link first, the
   * unique key fails ours: the savepoint rolls back (our record is never committed) and we
   * retry once, now editing the winner's record.
   */
  public async upsert(
    input: { entityType: unknown; source: unknown; externalId: unknown },
    ops: UpsertOperations,
    trx?: Knex.Transaction,
  ): Promise<UpsertResult> {
    const key = normaliseKey(input);

    return this.uow.withTransaction(
      async (trx) => {
        for (let attempt = 0; ; attempt++) {
          const row = await trx(TABLE).where(key).first();
          const linkedId: number | null = row?.entityId ?? null;
          if (
            linkedId !== null &&
            (await this.entityExists(key.entityType, linkedId, trx))
          ) {
            await ops.edit(linkedId);
            return { ...key, id: linkedId, created: false };
          }

          const savepoint = await trx.transaction();
          try {
            // A link to a deleted record is stale: replace it.
            if (row) await savepoint(TABLE).where({ id: row.id }).delete();
            const id = await ops.create(savepoint);
            const now = new Date();
            await savepoint(TABLE).insert({
              ...key,
              entityId: id,
              createdAt: now,
              updatedAt: now,
            });
            await savepoint.commit();
            return { ...key, id, created: true };
          } catch (error) {
            await savepoint.rollback().catch(() => undefined);
            if (attempt === 0 && isDuplicateKeyError(error)) continue;
            throw error;
          }
        }
      },
      trx,
      IsolationLevel.READ_COMMITTED,
    );
  }
}
