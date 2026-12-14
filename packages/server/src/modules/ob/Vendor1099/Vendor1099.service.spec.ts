import { Vendor1099Service } from './Vendor1099.service';
import { TaxIdCryptoService } from './TaxIdCrypto.service';
import { Ob1099ReportsController } from './Vendor1099.controller';

/** Tiny in-memory stand-in for the tenant knex calls the service makes. */
function fakeKnex(tables: Record<string, any[]>) {
  const builder = (table: string) => {
    const rows = () => tables[table] ?? (tables[table] = []);
    let filter: Record<string, unknown> = {};
    const match = (r: any) =>
      Object.entries(filter).every(([k, v]) => r[k] === v);
    const b: any = {
      where: (f: Record<string, unknown>) => ((filter = f), b),
      forUpdate: () => b,
      first: async () => rows().find(match),
      update: async (patch: any) => {
        rows()
          .filter(match)
          .forEach((r) => Object.assign(r, patch));
      },
      insert: async (row: any) => {
        rows().push({ id: rows().length + 1, ...row });
      },
    };
    return b;
  };
  const knex: any = (table: string) => builder(table);
  knex.transaction = async (cb: (trx: any) => Promise<void>) => cb(knex);
  return knex;
}

const KEY = 'unit-test-tax-id-key-0123456789';

function setup(key: string) {
  const tables: Record<string, any[]> = {
    contacts: [{ id: 5, contactService: 'vendor' }],
    obVendorTaxProfiles: [],
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new Vendor1099Service(
    () => fakeKnex(tables),
    new TaxIdCryptoService(() => key),
    {} as any,
    audit as any,
  );
  return { service, tables, audit };
}

describe('M7-3a Vendor1099Service tax profile', () => {
  it('stores the tax ID encrypted, never in plain text, and answers masked', async () => {
    const { service, tables, audit } = setup(KEY);
    const res = await service.editTaxProfile(5, {
      track_1099: true,
      tax_id_type: 'ssn',
      tax_id: '123-45-6789',
    });
    expect(res.tax_id_masked).toBe('***-**-6789');
    expect(JSON.stringify(res)).not.toContain('123456789');
    const row = tables.obVendorTaxProfiles[0];
    expect(row.taxIdEncrypted).toMatch(/^v1:/);
    expect(row.taxIdEncrypted).not.toContain('123456789');
    expect(row.taxIdLast4).toBe('6789');
    expect(row.trackPayments).toBe(true);
    expect(new TaxIdCryptoService(() => KEY).decrypt(row.taxIdEncrypted)).toBe(
      '123456789',
    );
    // The audit row carries no digits of the ID.
    expect(JSON.stringify((audit.record.mock.calls as any[])[0])).not.toMatch(
      /6789/,
    );
  });

  it('refuses a tax ID without the key and writes nothing', async () => {
    const { service, tables } = setup('');
    await expect(
      service.editTaxProfile(5, { track_1099: true, tax_id: '123456789' }),
    ).rejects.toMatchObject({ errorType: 'TAX_ID_ENCRYPTION_UNAVAILABLE' });
    expect(tables.obVendorTaxProfiles).toHaveLength(0);
  });

  it('saves the flag alone without the key', async () => {
    const { service, tables } = setup('');
    const res = await service.editTaxProfile(5, { track_1099: true });
    expect(res.track_1099).toBe(true);
    expect(res.encryption_available).toBe(false);
    expect(tables.obVendorTaxProfiles[0].taxIdEncrypted).toBeUndefined();
  });

  it('clears the tax ID with null and keeps it when omitted', async () => {
    const { service, tables } = setup(KEY);
    await service.editTaxProfile(5, { track_1099: true, tax_id: '987654321' });
    await service.editTaxProfile(5, { track_1099: false });
    expect(tables.obVendorTaxProfiles[0].taxIdLast4).toBe('4321');
    const cleared = await service.editTaxProfile(5, {
      track_1099: false,
      tax_id: null,
    });
    expect(cleared.has_tax_id).toBe(false);
    expect(tables.obVendorTaxProfiles[0].taxIdEncrypted).toBeNull();
  });

  it('rejects an invalid tax ID and an unknown vendor', async () => {
    const { service } = setup(KEY);
    await expect(
      service.editTaxProfile(5, { track_1099: true, tax_id: '12-34' }),
    ).rejects.toMatchObject({ errorType: 'TAX_ID_INVALID' });
    await expect(service.getTaxProfile(77)).rejects.toMatchObject({
      errorType: 'VENDOR_NOT_FOUND',
    });
  });
});

describe('M7-3a full tax ID export permission', () => {
  it('refuses full IDs without the export ability and does not export', async () => {
    const exportSummary = jest.fn();
    const controller = new Ob1099ReportsController({ exportSummary } as any);
    const req: any = { ability: { can: () => false } };
    await expect(
      controller.export('2026', 'all', 'true', req, {} as any),
    ).rejects.toMatchObject({ errorType: 'EXPORT_FULL_TAX_IDS_FORBIDDEN' });
    expect(exportSummary).not.toHaveBeenCalled();
  });

  it('checks the Export1099TaxIds ability on Vendor and allows a masked export without it', async () => {
    const exportSummary = jest.fn(async () => ({
      filename: 'f.csv',
      csv: 'x',
    }));
    const controller = new Ob1099ReportsController({ exportSummary } as any);
    const can = jest.fn(() => true);
    const res: any = { set: jest.fn(), send: jest.fn() };
    await controller.export(
      '2026',
      'all',
      'true',
      { ability: { can } } as any,
      res,
    );
    expect(can).toHaveBeenCalledWith('Export1099TaxIds', 'Vendor');
    expect(exportSummary).toHaveBeenCalledWith('2026', 'all', true);

    const noAbility: any = { ability: { can: () => false } };
    await controller.export('2026', 'all', undefined, noAbility, res);
    expect(exportSummary).toHaveBeenLastCalledWith('2026', 'all', false);
  });
});
