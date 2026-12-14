import { randomUUID } from 'node:crypto';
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
import { PendingLink, pendingLinkStore } from './ExternalIds.context';

export const EXTERNAL_ID_MAX_LENGTH = 255;
export const SOURCE_MAX_LENGTH = 100;

const TABLE = 'obExternalIds';

export interface ExternalIdKey {
  entityType: ObEntityType;
  source: string;
  externalId: string;
}

/** What an upsert does with the engine: create (in its own transaction) or edit an existing record. */
export interface UpsertOperations {
  create: () => Promise<number>;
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

/**
 * Sources starting with `qbo` belong to the QuickBooks migration import (M1/M2). Case-insensitive on purpose,
 * so `QBO-csv` look-alikes can't be created through the generic integration routes either.
 */
export function isReservedSource(source: unknown): boolean {
  return typeof source === 'string' && /^qbo(-|$)/i.test(source.trim());
}

/** Throws 400 EXTERNAL_SOURCE_RESERVED for a reserved source; used at the HTTP boundary only. */
export function assertSourceNotReserved(source: unknown): void {
  if (isReservedSource(source)) {
    throw new ServiceError(
      'EXTERNAL_SOURCE_RESERVED',
      'Sources starting with qbo are reserved for QuickBooks migration imports.',
    );
  }
}

/** Retries after a lost race; the second pass normally finds the winner's link and edits. */
export const UPSERT_MAX_RETRIES = 2;

const isDeadlockError = (error: any) => {
  const e = error?.nativeError ?? error;
  return e?.code === 'ER_LOCK_DEADLOCK' || e?.errno === 1213;
};

export const isRetryableUpsertError = (error: any) =>
  isDuplicateKeyError(error) ||
  isDeadlockError(error) ||
  error?.code === CLAIM_LOST;

/** An unfilled claim older than this belongs to a crashed request and can be taken over. */
export const CLAIM_STALE_MS = 60_000;
/** How long a request waits for another request's claim to be filled. */
export const CLAIM_WAIT_MS = 10_000;
const CLAIM_LOST = 'EXTERNAL_ID_CLAIM_LOST';

/** Runs engine work through the organization's upsert gate (UpsertGate.ts). */
export type UpsertGateFn = <T>(work: () => Promise<T>) => Promise<T>;

interface PendingClaim {
  claimId: number;
  claimToken: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const isStaleClaim = (row: {
  entityId: number | null;
  claimedAt?: Date | string | null;
}) =>
  row.entityId === null &&
  (!row.claimedAt ||
    new Date(row.claimedAt).getTime() < Date.now() - CLAIM_STALE_MS);

const claimLostError = () =>
  Object.assign(new Error('The external id claim was taken over.'), {
    code: CLAIM_LOST,
  });

const pendingError = (key: ExternalIdKey) =>
  new ServiceError(
    'EXTERNAL_ID_PENDING',
    `Another request is still creating the ${key.entityType} for ${key.source} id ${key.externalId}. Retry shortly.`,
    { ...key, retryable: true },
    HttpStatus.CONFLICT,
  );

/** Raw mysql2 errors carry the code; objection wraps them (UniqueViolationError + nativeError). */
function isDuplicateKeyError(error: any): boolean {
  const e = error?.nativeError ?? error;
  return (
    e?.code === 'ER_DUP_ENTRY' ||
    e?.errno === 1062 ||
    error?.name === 'UniqueViolationError'
  );
}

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
    if (def.deletedCol) query.whereNull(def.deletedCol);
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
          if (holder && holder.entityId === null && !isStaleClaim(holder)) {
            throw pendingError(key);
          }
          if (holder) {
            // A link to a deleted record (or a stale claim) can be reassigned.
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
    const row = await this.externalIdModel()
      .query()
      .where(key)
      .whereNotNull('entityId')
      .first();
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
    if (!row || row.entityId === null) {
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
   * Fills the upsert's claim with the new record's id inside the engine's create transaction.
   * Called by ExternalIdsSubscriber from the `onCreated` event of the upserted type. If the claim
   * is gone (taken over as stale, or deleted), the create is rolled back with a retryable error.
   */
  public async linkPendingCreate(
    entityType: ObEntityType,
    entityId: number,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const pending = pendingLinkStore.getStore();
    if (!pending || pending.linked || pending.key.entityType !== entityType) {
      return;
    }
    await this.fillClaim(pending, entityId, trx);
  }

  private async fillClaim(
    pending: PendingLink,
    entityId: number,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const updated = await this.db(trx)(TABLE)
      .where({ id: pending.claimId, claimToken: pending.claimToken })
      .whereNull('entityId')
      .update({
        entityId,
        claimedAt: null,
        claimToken: null,
        updatedAt: new Date(),
      });
    if (!updated) throw claimLostError();
    pending.linked = true;
  }

  /**
   * Inserts a claim row for the key in its own short, committed statement. Returns the claim, or
   * null if the key already has a row (no lock is waited on: the unique index rejects at once).
   */
  private async insertClaim(key: ExternalIdKey): Promise<PendingClaim | null> {
    const now = new Date();
    const claimToken = randomUUID();
    try {
      const [id] = await this.db()(TABLE).insert({
        ...key,
        entityId: null,
        claimedAt: now,
        claimToken,
        createdAt: now,
        updatedAt: now,
      });
      return { claimId: Number(id), claimToken };
    } catch (error) {
      if (isDuplicateKeyError(error)) return null;
      throw error;
    }
  }

  /** Atomically takes over a stale claim (NULL entity id, older than the stale window). */
  private async takeOverClaim(row: any): Promise<PendingClaim | null> {
    const claimToken = randomUUID();
    const updated = await this.db()(TABLE)
      .where({ id: row.id, claimToken: row.claimToken })
      .whereNull('entityId')
      .where('claimedAt', '<', new Date(Date.now() - CLAIM_STALE_MS))
      .update({ claimedAt: new Date(), claimToken, updatedAt: new Date() });
    return updated ? { claimId: row.id, claimToken } : null;
  }

  /** Best-effort removal of our unfilled claim after a failed create. */
  private async releaseClaim(claim: PendingClaim): Promise<void> {
    try {
      await this.db()(TABLE)
        .where({ id: claim.claimId, claimToken: claim.claimToken })
        .whereNull('entityId')
        .delete();
    } catch {
      // A leftover claim goes stale and is taken over after CLAIM_STALE_MS.
    }
  }

  /** Polls (no transaction) until the key's claim is filled, released or the wait runs out. */
  private async waitForClaim(
    key: ExternalIdKey,
  ): Promise<'filled' | 'gone' | 'pending'> {
    const deadline = Date.now() + CLAIM_WAIT_MS;
    let delay = 50;
    while (Date.now() < deadline) {
      await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
      delay = Math.min(delay * 2, 1000);
      const row = await this.db()(TABLE).where(key).first();
      if (!row) return 'gone';
      if (row.entityId !== null) return 'filled';
      if (isStaleClaim(row)) return 'gone';
    }
    return 'pending';
  }

  /**
   * Creates or edits the record linked to (type, source, external id).
   *
   * Claim-row protocol (no request ever waits on a row lock, and no transaction is held around
   * the engine call, which validates on pooled connections before opening its own):
   * 1. A row with a live record: edit it through the engine.
   * 2. No row: insert a claim (entity id NULL) in its own committed statement. The winner runs
   *    the engine's create; the `onCreated` subscriber fills the claim inside the engine's
   *    transaction. A failed create releases the claim.
   * 3. A fresh unfilled claim (another request is creating): poll briefly, then edit the
   *    winner's record, or answer 409 EXTERNAL_ID_PENDING (retryable) if it is still unfilled.
   * 4. A stale claim (crashed request) is taken over with a conditional UPDATE; a link to a
   *    deleted record is replaced.
   * Upserts never run inside an Idempotency-Key transaction; the routes ignore that header.
   */
  public async upsert(
    input: { entityType: unknown; source: unknown; externalId: unknown },
    ops: UpsertOperations,
    gate: UpsertGateFn = (work) => work(),
  ): Promise<UpsertResult> {
    const key = normaliseKey(input);

    for (let attempt = 0; attempt <= UPSERT_MAX_RETRIES + 2; attempt++) {
      const row = await this.db()(TABLE).where(key).first();

      if (row && row.entityId !== null) {
        if (await this.entityExists(key.entityType, row.entityId)) {
          await gate(() => ops.edit(row.entityId));
          return { ...key, id: row.entityId, created: false };
        }
        // Link to a deleted record: drop it (conditionally) and claim afresh.
        await this.db()(TABLE)
          .where({ id: row.id, entityId: row.entityId })
          .delete();
        continue;
      }
      if (row && !isStaleClaim(row)) {
        const state = await this.waitForClaim(key);
        if (state === 'pending') throw pendingError(key);
        continue;
      }
      // Claim only after a gate slot is ours, so time queued at the gate never ages the claim.
      const outcome = await gate(() =>
        this.claimAndCreate(key, row, ops, attempt < UPSERT_MAX_RETRIES),
      );
      if (outcome !== null) return { ...key, id: outcome, created: true };
    }
    throw pendingError(key);
  }

  /**
   * Takes the claim (insert, or takeover of the given stale claim), runs the engine create and
   * fills the claim. Returns the new id, or null when the caller should re-resolve the key.
   */
  private async claimAndCreate(
    key: ExternalIdKey,
    staleRow: any,
    ops: UpsertOperations,
    canRetry: boolean,
  ): Promise<number | null> {
    const claim = staleRow
      ? await this.takeOverClaim(staleRow)
      : await this.insertClaim(key);
    if (!claim) return null;

    const pending: PendingLink = { key, ...claim, linked: false };
    try {
      const id = await pendingLinkStore.run(pending, () => ops.create());
      if (!pending.linked) await this.fillClaim(pending, id);
      return id;
    } catch (error) {
      // A fill inside the engine transaction is undone if that transaction rolls back.
      pending.linked = false;
      if (canRetry && isRetryableUpsertError(error)) return null;
      throw error;
    } finally {
      // Always release: the delete matches only an unfilled claim with our token, so it is a
      // no-op after a committed fill and frees the key after a rolled-back one.
      await this.releaseClaim(claim);
    }
  }
}
