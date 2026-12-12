import { ExternalIdsService, normaliseKey } from './ExternalIds.service';
import { toEditDto } from './IntegrationsUpsert.service';
import { EditCustomerDto } from '@/modules/Customers/dtos/EditCustomer.dto';

/**
 * A tiny in-memory stand-in for the tenant knex, covering only the calls `upsert` makes on
 * `obExternalIds`. Rows written in a transaction are discarded when the work throws.
 */
function fakeDb() {
  const rows: any[] = [];
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([k, v]) => row[k] === v);

  const trx: any = (table: string) => {
    if (table !== 'obExternalIds') throw new Error(`unexpected table ${table}`);
    let where: any = {};
    const qb: any = {
      insert(values: any) {
        return {
          onConflict: () => ({
            merge: async () => {
              const key = {
                entityType: values.entityType,
                source: values.source,
                externalId: values.externalId,
              };
              if (!rows.some((r) => matches(r, key))) rows.push({ ...values });
            },
          }),
        };
      },
      where(w: any) {
        where = { ...where, ...w };
        return qb;
      },
      forUpdate() {
        return qb;
      },
      async first() {
        return rows.find((r) => matches(r, where));
      },
      async update(values: any) {
        rows
          .filter((r) => matches(r, where))
          .forEach((r) => Object.assign(r, values));
      },
    };
    return qb;
  };
  const uow: any = {
    withTransaction: async (work: any) => {
      const snapshot = rows.map((r) => ({ ...r }));
      try {
        return await work(trx);
      } catch (e) {
        rows.splice(0, rows.length, ...snapshot);
        throw e;
      }
    },
  };
  return { rows, uow };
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

  function setup(existing: Set<number>) {
    const { rows, uow } = fakeDb();
    const service = new ExternalIdsService(
      uow,
      (() => null) as any,
      (() => null) as any,
    );
    jest
      .spyOn(service, 'entityExists')
      .mockImplementation(async (_t, id) => existing.has(id));
    let nextId = 100;
    const ops = {
      create: jest.fn(async () => {
        const id = nextId++;
        existing.add(id);
        return id;
      }),
      edit: jest.fn(async () => undefined),
    };
    return { rows, service, ops };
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

  it('different sources or types are different keys', async () => {
    const { rows, service, ops } = setup(new Set());
    await service.upsert(key, ops);
    await service.upsert({ ...key, source: 'crm' }, ops);
    await service.upsert({ ...key, entityType: 'vendor' }, ops);
    expect(ops.create).toHaveBeenCalledTimes(3);
    expect(rows).toHaveLength(3);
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

  it('validates the key before opening a transaction', async () => {
    const { service, ops } = setup(new Set());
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
