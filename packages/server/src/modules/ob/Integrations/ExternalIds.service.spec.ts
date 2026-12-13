import { ExternalIdsService, normaliseKey } from './ExternalIds.service';
import {
  IntegrationsUpsertService,
  toEditDto,
} from './IntegrationsUpsert.service';
import { EditCustomerDto } from '@/modules/Customers/dtos/EditCustomer.dto';

/**
 * A tiny in-memory stand-in for the tenant knex, covering the calls the claim-row upsert makes on
 * `obExternalIds`. Statements autocommit (as the claim does); `engineTrx()` gives a transaction
 * that restores a snapshot on rollback. Inserting a duplicate key throws ER_DUP_ENTRY.
 */
function fakeDb() {
  const rows: any[] = [];
  let nextRowId = 1;
  const keyOf = (r: any) => `${r.entityType}|${r.source}|${r.externalId}`;

  const query = (table: string) => {
    if (table !== 'obExternalIds') throw new Error(`unexpected table ${table}`);
    const preds: Array<(r: any) => boolean> = [];
    const qb: any = {
      where(w: any, op?: string, value?: any) {
        if (typeof w === 'string') {
          preds.push(
            (r) => op === '<' && new Date(r[w]).getTime() < value.getTime(),
          );
        } else {
          preds.push((r) => Object.entries(w).every(([k, v]) => r[k] === v));
        }
        return qb;
      },
      whereNull(col: string) {
        preds.push((r) => r[col] === null || r[col] === undefined);
        return qb;
      },
      whereNotNull(col: string) {
        preds.push((r) => r[col] !== null && r[col] !== undefined);
        return qb;
      },
      async first() {
        return rows.find((r) => preds.every((p) => p(r)));
      },
      async update(values: any) {
        const hit = rows.filter((r) => preds.every((p) => p(r)));
        hit.forEach((r) => Object.assign(r, values));
        return hit.length;
      },
      async delete() {
        let n = 0;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (preds.every((p) => p(rows[i]))) {
            rows.splice(i, 1);
            n++;
          }
        }
        return n;
      },
      async insert(values: any) {
        if (rows.some((r) => keyOf(r) === keyOf(values))) {
          throw Object.assign(new Error('Duplicate entry'), {
            code: 'ER_DUP_ENTRY',
          });
        }
        const id = nextRowId++;
        rows.push({ id, ...values });
        return [id];
      },
    };
    return qb;
  };
  const knex: any = (table: string) => query(table);
  const engineTrx = () => {
    const snapshot = rows.map((r) => ({ ...r }));
    return {
      trx: knex,
      // Restores our writes; rows other requests committed meanwhile (flag otherTrx) survive.
      rollback: () => {
        const kept = rows.filter((r) => r.otherTrx);
        const restored = snapshot.filter(
          (x) => !kept.some((r) => r.id === x.id),
        );
        rows.splice(0, rows.length, ...restored, ...kept);
      },
    };
  };
  return { rows, knex, engineTrx };
}

describe('normaliseKey', () => {
  it('trims and keeps case', () => {
    expect(
      normaliseKey({
        entityType: 'customer',
        source: ' Shop ',
        externalId: ' C-1 ',
      }),
    ).toEqual({ entityType: 'customer', source: 'Shop', externalId: 'C-1' });
  });

  it('accepts numeric external ids', () => {
    expect(
      normaliseKey({ entityType: 'item', source: 's', externalId: 42 })
        .externalId,
    ).toBe('42');
  });

  it('rejects unknown types, empty and over-long values', () => {
    expect(() =>
      normaliseKey({ entityType: 'widget', source: 's', externalId: '1' }),
    ).toThrow(/Unknown entity type/);
    expect(() =>
      normaliseKey({ entityType: 'item', source: ' ', externalId: '1' }),
    ).toThrow(/source/);
    expect(() =>
      normaliseKey({
        entityType: 'item',
        source: 's',
        externalId: 'x'.repeat(256),
      }),
    ).toThrow(/external_id/);
  });
});

describe('ExternalIdsService.upsert (claim-row protocol)', () => {
  const key = { entityType: 'customer', source: 'shop', externalId: 'C-1' };

  /**
   * `ops.create` stands in for an engine create: its own transaction, with the `onCreated`
   * subscriber (linkPendingCreate) filling the claim inside it. `during` runs mid-create.
   */
  function setup(existing = new Set<number>(), during?: () => void) {
    const db = fakeDb();
    const service = new ExternalIdsService(
      {} as any,
      (() => db.knex) as any,
      (() => null) as any,
    );
    jest
      .spyOn(service, 'entityExists')
      .mockImplementation(async (_t, id) => existing.has(id));
    let nextId = 100;
    const ops = {
      create: jest.fn(async () => {
        const t = db.engineTrx();
        try {
          const id = nextId++;
          during?.();
          await service.linkPendingCreate(key.entityType as any, id, t.trx);
          existing.add(id);
          return id;
        } catch (e) {
          t.rollback();
          throw e;
        }
      }),
      edit: jest.fn(async () => undefined),
    };
    return { rows: db.rows, service, ops, existing };
  }

  beforeEach(() => jest.useRealTimers());

  it('claims, creates and fills the claim; a second call edits', async () => {
    const { rows, service, ops } = setup();
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: true,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entityId: 100,
      claimedAt: null,
      claimToken: null,
    });

    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: false,
    });
    expect(ops.create).toHaveBeenCalledTimes(1);
    expect(ops.edit).toHaveBeenCalledWith(100);
  });

  it('fill, then the engine transaction rolls back: the claim is released and a retry creates', async () => {
    const { rows, service, ops } = setup();
    const create = ops.create.getMockImplementation()!;
    ops.create.mockImplementationOnce(async () => {
      // Our subscriber fills the claim, then a later subscriber fails and the engine rolls back.
      const t = { snapshot: rows.map((r) => ({ ...r })) };
      await service.linkPendingCreate('customer', 500, (service as any).db());
      rows.splice(0, rows.length, ...t.snapshot);
      throw new Error('GL subscriber failed');
    });
    await expect(service.upsert(key, ops)).rejects.toThrow(
      'GL subscriber failed',
    );
    expect(rows).toHaveLength(0);

    ops.create.mockImplementation(create);
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: true,
    });
  });

  it('fill, then a deadlock rolls back: the same call retries and creates', async () => {
    const { rows, service, ops } = setup();
    ops.create.mockImplementationOnce(async () => {
      const snapshot = rows.map((r) => ({ ...r }));
      await service.linkPendingCreate('customer', 500, (service as any).db());
      rows.splice(0, rows.length, ...snapshot);
      throw Object.assign(new Error('Deadlock'), { errno: 1213 });
    });
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: true,
    });
    expect(rows.map((r) => r.entityId)).toEqual([100]);
  });

  it('claims only once inside the gate', async () => {
    const { rows, service, ops } = setup();
    const seen: number[] = [];
    const gate = async <T>(work: () => Promise<T>) => {
      seen.push(rows.length);
      return work();
    };
    await service.upsert(key, ops, gate);
    expect(seen).toEqual([0]);
  });

  it('a failed create releases the claim', async () => {
    const { rows, service, ops } = setup();
    ops.create.mockRejectedValueOnce(new Error('validation failed'));
    await expect(service.upsert(key, ops)).rejects.toThrow('validation failed');
    expect(rows).toHaveLength(0);
  });

  it('fills the claim itself if the create fired no subscriber', async () => {
    const { rows, service, ops } = setup();
    ops.create.mockResolvedValueOnce(55);
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 55,
      created: true,
    });
    expect(rows[0].entityId).toBe(55);
  });

  it('a loser waits for the claim to be filled, then edits the winner', async () => {
    const { rows, service, ops, existing } = setup();
    rows.push({
      id: 9,
      ...key,
      entityId: null,
      claimedAt: new Date(),
      claimToken: 'w',
    });
    setTimeout(() => {
      existing.add(7);
      Object.assign(rows[0], {
        entityId: 7,
        claimedAt: null,
        claimToken: null,
      });
    }, 120);
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 7,
      created: false,
    });
    expect(ops.create).not.toHaveBeenCalled();
    expect(ops.edit).toHaveBeenCalledWith(7);
  });

  it('a loser whose winner failed claims the key and creates', async () => {
    const { rows, service, ops } = setup();
    rows.push({
      id: 9,
      ...key,
      entityId: null,
      claimedAt: new Date(),
      claimToken: 'w',
    });
    setTimeout(() => rows.splice(0, 1), 80);
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: true,
    });
  });

  it('answers 409 EXTERNAL_ID_PENDING when the claim stays unfilled', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    const { rows, service, ops } = setup();
    rows.push({
      id: 9,
      ...key,
      entityId: null,
      claimedAt: new Date(),
      claimToken: 'w',
    });
    const pending = service.upsert(key, ops).catch((e) => e);
    for (let i = 0; i < 40; i++) await jest.advanceTimersByTimeAsync(500);
    const error = await pending;
    expect(error.errorType).toBe('EXTERNAL_ID_PENDING');
    expect(error.httpStatus).toBe(409);
    expect(ops.create).not.toHaveBeenCalled();
  });

  it('takes over a stale claim atomically and creates', async () => {
    const { rows, service, ops } = setup();
    const old = new Date(Date.now() - 120_000);
    rows.push({
      id: 9,
      ...key,
      entityId: null,
      claimedAt: old,
      claimToken: 'dead',
    });
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: true,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 9, entityId: 100 });
  });

  it('a lost takeover race re-resolves instead of creating twice', async () => {
    const { rows, service, ops, existing } = setup();
    const old = new Date(Date.now() - 120_000);
    rows.push({
      id: 9,
      ...key,
      entityId: null,
      claimedAt: old,
      claimToken: 'dead',
    });
    // Another request takes the stale claim and finishes just before our conditional UPDATE.
    const takeOver = (service as any).takeOverClaim.bind(service);
    jest
      .spyOn(service as any, 'takeOverClaim')
      .mockImplementationOnce(async (row: any) => {
        existing.add(7);
        Object.assign(rows[0], {
          entityId: 7,
          claimedAt: null,
          claimToken: null,
        });
        return takeOver(row);
      });
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 7,
      created: false,
    });
    expect(ops.create).not.toHaveBeenCalled();
  });

  it('a create whose claim was taken over rolls back and edits the new owner', async () => {
    const existing = new Set<number>();
    const { rows, service, ops } = setup(existing, () => {
      if (rows[0]?.otherTrx) return;
      // While we create, our claim is taken over and filled by another request.
      existing.add(7);
      Object.assign(rows[0], { entityId: 7, claimToken: null, otherTrx: true });
    });
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 7,
      created: false,
    });
    expect(ops.edit).toHaveBeenCalledWith(7);
    expect(existing.has(100)).toBe(false);
    expect(rows.map((r) => r.entityId)).toEqual([7]);
  });

  it('replaces a link whose record was deleted', async () => {
    const existing = new Set<number>();
    const { rows, service, ops } = setup(existing);
    await service.upsert(key, ops);
    existing.delete(100);
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 101,
      created: true,
    });
    expect(rows.map((r) => r.entityId)).toEqual([101]);
  });

  it('retries a deadlocked create', async () => {
    const { service, ops } = setup();
    ops.create.mockRejectedValueOnce(
      Object.assign(new Error('Deadlock'), { errno: 1213 }),
    );
    expect(await service.upsert(key, ops)).toEqual({
      ...key,
      id: 100,
      created: true,
    });
  });

  it('ignores creates of another type in the same context', async () => {
    const { rows, service } = setup();
    await service.upsert(key, {
      create: async () => {
        await service.linkPendingCreate('invoice', 9);
        return 10;
      },
      edit: async () => undefined,
    });
    expect(rows.map((r) => [r.entityType, r.entityId])).toEqual([
      ['customer', 10],
    ]);
  });

  it('validates the key before touching the database', async () => {
    const { service, ops } = setup();
    await expect(
      service.upsert({ ...key, externalId: '' }, ops),
    ).rejects.toThrow(/external_id/);
    expect(ops.create).not.toHaveBeenCalled();
  });
});

describe('toEditDto', () => {
  it('drops fields the edit DTO does not accept', async () => {
    const dto = await toEditDto(EditCustomerDto, {
      customerType: 'business',
      displayName: 'Harbor Lights Catering',
      openingBalance: 500,
    });
    expect(dto.displayName).toBe('Harbor Lights Catering');
    expect((dto as any).openingBalance).toBeUndefined();
  });

  it('rejects an invalid body', async () => {
    await expect(
      toEditDto(EditCustomerDto, { customerType: 'business' }),
    ).rejects.toThrow();
  });
});

describe('IntegrationsUpsertService', () => {
  it('edits a lost race with the request as sent, not the DTO create mutated', async () => {
    const edits: any[] = [];
    const externalIds: any = {
      upsert: async (_key: any, ops: any) => {
        await ops.create().catch(() => undefined);
        await ops.edit(5);
        return { id: 5, created: false };
      },
    };
    const customers: any = {
      createCustomer: async (dto: any) => {
        dto.displayName = 'mutated by create';
        throw new Error('lost race');
      },
      editCustomer: async (id: number, dto: any) =>
        edits.push([id, dto.displayName]),
    };
    const service = new IntegrationsUpsertService(
      externalIds,
      customers,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await service.upsertCustomer({ source: 'shop', externalId: 'C-1' }, {
      customerType: 'business',
      displayName: 'Harbor Lights Catering',
    } as any);
    expect(edits).toEqual([[5, 'Harbor Lights Catering']]);
  });
});
