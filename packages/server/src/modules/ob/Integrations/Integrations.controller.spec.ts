import { IntegrationsController } from './Integrations.controller';
import { isReservedSource } from './ExternalIds.service';

const everything = { can: () => true };
const req = { ability: everything } as any;

function makeController(stored = { entityType: 'customer', source: 'shop' }) {
  const externalIds = {
    setExternalId: jest.fn(async () => ({})),
    lookup: jest.fn(async () => ({})),
    listForEntity: jest.fn(async () => []),
    getById: jest.fn(async () => ({ id: 7, entityId: 1, ...stored })),
    deleteById: jest.fn(async () => undefined),
  };
  const upserts = {
    upsertCustomer: jest.fn(async () => ({})),
    upsertVendor: jest.fn(async () => ({})),
    upsertItem: jest.fn(async () => ({})),
    upsertInvoice: jest.fn(async () => ({})),
    upsertEstimate: jest.fn(async () => ({})),
  };
  const controller = new IntegrationsController(
    externalIds as any,
    upserts as any,
  );
  return { controller, externalIds, upserts };
}

const RESERVED = ['qbo', 'qbo-csv', 'QBO-x', '  qbo-csv '];
const ALLOWED = ['qboe', 'acme'];

const UPSERTS = [
  ['upsertCustomer', 'upsertCustomer'],
  ['upsertVendor', 'upsertVendor'],
  ['upsertItem', 'upsertItem'],
  ['upsertInvoice', 'upsertInvoice'],
  ['upsertEstimate', 'upsertEstimate'],
] as const;

const reservedError = expect.objectContaining({
  errorType: 'EXTERNAL_SOURCE_RESERVED',
  httpStatus: 400,
});

describe('isReservedSource', () => {
  it('matches qbo and qbo-* case-insensitively after trimming', () => {
    for (const s of RESERVED) expect(isReservedSource(s)).toBe(true);
    for (const s of [...ALLOWED, '', 'my-qbo', undefined, 5]) {
      expect(isReservedSource(s)).toBe(false);
    }
  });
});

describe('IntegrationsController reserved qbo* sources', () => {
  it.each(RESERVED)('refuses PUT external-ids with source %j', async (s) => {
    const { controller, externalIds } = makeController();
    expect(() =>
      controller.setExternalId(
        {
          entityType: 'customer',
          entityId: 1,
          source: s,
          externalId: 'X',
        } as any,
        req,
      ),
    ).toThrow(reservedError);
    expect(externalIds.setExternalId).not.toHaveBeenCalled();
  });

  it.each(RESERVED)('refuses every upsert route with source %j', (s) => {
    const { controller, upserts } = makeController();
    for (const [route, method] of UPSERTS) {
      expect(() =>
        (controller as any)[route](
          { source: s, externalId: 'X' },
          { displayName: 'A' },
        ),
      ).toThrow(reservedError);
      expect(upserts[method]).not.toHaveBeenCalled();
    }
  });

  it.each(ALLOWED)('allows source %j on write routes', async (s) => {
    const { controller, externalIds, upserts } = makeController();
    await controller.setExternalId(
      {
        entityType: 'customer',
        entityId: 1,
        source: s,
        externalId: 'X',
      } as any,
      req,
    );
    expect(externalIds.setExternalId).toHaveBeenCalledTimes(1);
    for (const [route, method] of UPSERTS) {
      await (controller as any)[route]({ source: s, externalId: 'X' }, {});
      expect(upserts[method]).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses to delete a link stored under a reserved source', async () => {
    const { controller, externalIds } = makeController({
      entityType: 'invoice',
      source: 'qbo-csv',
    });
    await expect(controller.deleteExternalId(7, req)).rejects.toEqual(
      reservedError,
    );
    expect(externalIds.deleteById).not.toHaveBeenCalled();
  });

  it('deletes a link stored under a normal source', async () => {
    const { controller, externalIds } = makeController();
    await expect(controller.deleteExternalId(7, req)).resolves.toMatchObject({
      id: 7,
    });
    expect(externalIds.deleteById).toHaveBeenCalledWith(7);
  });

  it('still allows read-only lookup and list of qbo-csv links', async () => {
    const { controller, externalIds } = makeController();
    await controller.lookupExternalId(
      { entityType: 'customer', source: 'qbo-csv', externalId: 'X' } as any,
      req,
    );
    await controller.listExternalIds(
      { entityType: 'customer', entityId: 1 } as any,
      req,
    );
    expect(externalIds.lookup).toHaveBeenCalledTimes(1);
    expect(externalIds.listForEntity).toHaveBeenCalledTimes(1);
  });
});
