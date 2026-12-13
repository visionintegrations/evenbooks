import { ExternalIdsService, normaliseKey } from './ExternalIds.service';
import {
  IntegrationsUpsertService,
  toEditDto,
} from './IntegrationsUpsert.service';
import { EditCustomerDto } from '@/modules/Customers/dtos/EditCustomer.dto';

/**
 * A tiny in-memory stand-in for the tenant knex, covering only the calls `upsert` makes on
 * `obExternalIds`. Savepoints and the outer transaction restore a snapshot on rollback, and
 * inserting a duplicate key throws ER_DUP_ENTRY like MySQL's unique index.
 */
function fakeDb() {
  const rows: any[] = [];
  let nextRowId = 1;
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const keyOf = (r: any) => `${r.entityType}|${r.source}|${r.externalId}`;

  const query: any = (table: string) => {
    if (table !== 'obExternalIds') throw new Error(`unexpected table ${table}`);
    let where: any = {};
    const qb: any = {
      where(w: any) {
        where = { ...where, ...w };
        return qb;
      },
      async first() {
        return rows.find((r) => matches(r, where));
      },
      async delete() {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (matches(rows[i], where)) rows.splice(i, 1);
        }
      },
      async insert(values: any) {
        if (rows.some((r) => keyOf(r) === keyOf(values))) {
          throw Object.assign(new Error('Duplicate entry'), {
            code: 'ER_DUP_ENTRY',
          });
        }
        rows.push({ id: nextRowId++, ...values });
      },
    };
    return qb;
  };
  const withSnapshot = () => {
    const snapshot = rows.map((r) => ({ ...r }));
    // Rows flagged `otherTrx` were committed by a concurrent request and survive our rollback.
    return () =>
      rows.splice(
        0,
        rows.length,
        ...snapshot,
        ...rows.filter(
          (r) => r.otherTrx && !snapshot.some((x) => x.id === r.id),
        ),
      );
  };
  const makeTrx = (): any => {
    const trx: any = (table: string) => query(table);
    trx.transaction = async () => {
      const restore = withSnapshot();
      const sp: any = makeTrx();
      sp.commit = async () => undefined;
      sp.rollback = async () => restore();
      return sp;
    };
    return trx;
  };
  const uow: any = {
    withTransaction: async (work: any) => {
      const restore = withSnapshot();
      try {
        return await work(makeTrx());
      } catch (e) {
        restore();
        throw e;
      }
    },
  };
  return { rows, uow, knex: makeTrx(), withSnapshot };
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

describe('ExternalIdsService.upsert', () => {
  const key = { entityType: 'customer', source: 'shop', externalId: 'C-1' };

  /**
   * `ops.create` stands in for an engine create: it runs in its own transaction and fires the
   * `onCreated` subscriber (linkPendingCreate) inside it. `beforeLink` lets a test commit a
   * competing request's link first.
   */
  function setup(existing: Set<number>, beforeLink?: () => void) {
    const db = fakeDb();
    const service = new ExternalIdsService(
      db.uow,
      (() => db.knex) as any,
      (() => null) as any,
    );
    jest
      .spyOn(service, 'entityExists')
      .mockImplementation(async (_t, id) => existing.has(id));
    let nextId = 100;
    const ops = {
      create: jest.fn(async () => {
        const restore = db.withSnapshot();
        try {
          const id = nextId++;
          beforeLink?.();
          await service.linkPendingCreate(key.entityType as any, id, db.knex);
          existing.add(id);
          return id;
        } catch (e) {
          restore();
          throw e;
        }
      }),
      edit: jest.fn(async () => undefined),
    };
    return { rows: db.rows, service, ops };
  }

  it('creates on first call and edits the same record on the second', async () => {
    const { rows, service, ops } = setup(new Set());

    const first = await service.upsert(key, ops);
    const second = await service.upsert(key, ops);

    expect(first).toEqual({ ...key, id: 100, created: true });
    expect(second).toEqual({ ...key, id: 100, created: false });
    expect(ops.create).toHaveBeenCalledTimes(1);
    expect(ops.edit).toHaveBeenCalledWith(100);
    expect(rows).toHaveLength(1);
    expect(rows[0].entityId).toBe(100);
  });

  it('different sources are different keys', async () => {
    const { rows, service, ops } = setup(new Set());
    await service.upsert(key, ops);
    await service.upsert({ ...key, source: 'crm' }, ops);
    expect(ops.create).toHaveBeenCalledTimes(2);
    expect(rows).toHaveLength(2);
  });

  it('replaces a link whose record was deleted', async () => {
    const existing = new Set<number>();
    const { rows, service, ops } = setup(existing);
    await service.upsert(key, ops);
    existing.delete(100);

    const again = await service.upsert(key, ops);
    expect(again).toEqual({ ...key, id: 101, created: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].entityId).toBe(101);
  });

  it('a failed create leaves no link behind', async () => {
    const { rows, service, ops } = setup(new Set());
    ops.create.mockRejectedValueOnce(new Error('validation failed'));

    await expect(service.upsert(key, ops)).rejects.toThrow('validation failed');
    expect(rows).toHaveLength(0);
  });

  it('links a create that did not fire the subscriber (fallback)', async () => {
    const { rows, service, ops } = setup(new Set());
    ops.create.mockResolvedValueOnce(55);
    const res = await service.upsert(key, ops);
    expect(res).toEqual({ ...key, id: 55, created: true });
    expect(rows.map((r) => r.entityId)).toEqual([55]);
  });

  it('ignores creates of another type in the same context', async () => {
    const { rows, service } = setup(new Set());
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
    const { service, ops } = setup(new Set());
    await expect(
      service.upsert({ ...key, externalId: '' }, ops),
    ).rejects.toThrow(/external_id/);
    expect(ops.create).not.toHaveBeenCalled();
  });

  it('a concurrent winner makes the loser roll back its create and edit instead', async () => {
    const existing = new Set<number>();
    let raced = false;
    const { rows, service, ops } = setup(existing, () => {
      if (raced) return;
      raced = true;
      // Another request commits its record (7) and link first.
      existing.add(7);
      rows.push({ id: 99, ...key, entityId: 7, otherTrx: true });
    });

    const result = await service.upsert(key, ops);

    expect(result).toEqual({ ...key, id: 7, created: false });
    expect(ops.create).toHaveBeenCalledTimes(1);
    expect(ops.edit).toHaveBeenCalledWith(7);
    expect(rows.map((r) => r.entityId)).toEqual([7]);
    expect(existing.has(100)).toBe(false);
  });

  it('retries a deadlocked create by re-resolving, then edits the winner', async () => {
    const existing = new Set<number>();
    const { rows, service, ops } = setup(existing);
    ops.create.mockImplementationOnce(async () => {
      existing.add(7);
      rows.push({ id: 98, ...key, entityId: 7, otherTrx: true });
      throw Object.assign(new Error('Deadlock found'), { errno: 1213 });
    });
    const result = await service.upsert(key, ops);
    expect(result).toEqual({ ...key, id: 7, created: false });
    expect(ops.edit).toHaveBeenCalledWith(7);
  });

  it('gives up after the retry budget', async () => {
    const { service, ops } = setup(new Set());
    const dup = () =>
      Promise.reject(
        Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' }),
      );
    ops.create.mockImplementation(dup);
    await expect(service.upsert(key, ops)).rejects.toThrow('Duplicate entry');
    expect(ops.create).toHaveBeenCalledTimes(3);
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
