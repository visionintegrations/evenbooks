import {
  QboImportService,
  migrationSource,
  withFullNames,
} from './QboImport.service';
import { OpeningBalancesService } from './OpeningBalances.service';
import { MigrationIndex } from './qbo/QboPlanner';

const csv = (lines: string[]) => Buffer.from(lines.join('\n'));

const baseIndex = (over: Partial<MigrationIndex> = {}): MigrationIndex => ({
  baseCurrency: 'USD',
  links: new Map(),
  accounts: [],
  contacts: [{ id: 50, displayName: 'Acme Events', fullName: 'Acme Events' }],
  contactLinks: new Map(),
  terms: [],
  items: [],
  documentNumbers: new Map(),
  ...over,
});

function makeImport(index: MigrationIndex, knex: any = () => ({})) {
  const externalIds = {
    upsert: jest.fn(async (key, ops) => {
      const id = await ops.create();
      return { ...key, id, created: true };
    }),
    setExternalId: jest.fn(async () => ({})),
  };
  const customers = {
    createCustomer: jest.fn(async () => ({ id: 101 })),
    editCustomer: jest.fn(),
  };
  const profiles = { editProfile: jest.fn(async () => ({})) };
  const paymentTerms = { createTerm: jest.fn(async () => ({ id: 77 })) };
  const tenancy = { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) };
  const svc = new QboImportService(
    knex as any,
    tenancy as any,
    externalIds as any,
    {} as any,
    customers as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    paymentTerms as any,
    profiles as any,
  );
  jest.spyOn(svc, 'buildIndex').mockResolvedValue(index);
  return { svc, externalIds, customers, profiles, paymentTerms };
}

describe('QboImportService', () => {
  it('dry run reports per-row actions and errors without writing', async () => {
    const { svc, externalIds } = makeImport(baseIndex());
    const out = await svc.dryRun(
      'customers',
      csv([
        'Customer,Email,Terms',
        'Acme Events,a@example.com,',
        'New Co,bad-email,',
      ]),
      {},
    );
    expect(out.totalRows).toBe(2);
    expect(out.errorRows).toBe(1);
    expect(
      out.rows.map((r) => [r.action, r.errors.map((e) => e.code)]),
    ).toEqual([
      ['match', []],
      [null, ['EMAIL_INVALID']],
    ]);
    expect(externalIds.upsert).not.toHaveBeenCalled();
  });

  it('commit refuses a file with errors unless skip_invalid', async () => {
    const { svc, externalIds } = makeImport(baseIndex());
    const file = csv([
      'Customer,Email',
      'New Co,bad-email',
      'Other Co,o@example.com',
    ]);
    await expect(svc.commit('customers', file, {})).rejects.toMatchObject({
      errorType: 'IMPORT_VALIDATION_FAILED',
    });
    expect(externalIds.upsert).not.toHaveBeenCalled();
    const out = await svc.commit('customers', file, { skipInvalid: true });
    expect(out).toMatchObject({ created: 1, skipped: 1, failed: 0 });
  });

  it('commit links matches, creates terms once and sets sub-customer parents from earlier rows', async () => {
    const { svc, externalIds, profiles, paymentTerms } =
      makeImport(baseIndex());
    const out = await svc.commit(
      'customers',
      csv([
        'Customer,Terms',
        'Blue Door Studio:Launch,Net 45',
        'Acme Events,',
        'Blue Door Studio,Net 45',
      ]),
      { source: 'qbo-test' },
    );
    expect(out).toMatchObject({ created: 2, matched: 1, failed: 0 });
    expect(paymentTerms.createTerm).toHaveBeenCalledTimes(1);
    expect(externalIds.setExternalId).toHaveBeenCalledWith({
      entityType: 'customer',
      entityId: 50,
      source: 'qbo-test',
      externalId: 'Acme Events',
    });
    // Parent row (file row 4) is committed before its child (row 2).
    const keys = externalIds.upsert.mock.calls.map((c) => c[0].externalId);
    expect(keys.indexOf('Blue Door Studio')).toBeLessThan(
      keys.indexOf('Blue Door Studio:Launch'),
    );
    expect(profiles.editProfile).toHaveBeenCalledWith(101, {
      parentCustomerId: 101,
      paymentTermId: 77,
    });
  });

  describe('conversion date', () => {
    const invoices = (date: string) =>
      csv([
        'Date,Transaction type,Num,Customer,Due date,Amount,Open balance',
        `${date},Invoice,1001,Acme Events,${date},100.00,100.00`,
      ]);
    const codes = (out: any) => out.rows[0].errors.map((e: any) => e.code);

    it('normalises a non-padded date before comparing', async () => {
      const { svc } = makeImport(baseIndex());
      const out = await svc.dryRun('invoices', invoices('07/01/2025'), {
        conversionDate: '2025-6-30',
      });
      expect(codes(out)).toEqual(['DATE_AFTER_CONVERSION']);
    });

    it('accepts the QuickBooks MM/DD/YYYY format', async () => {
      const { svc } = makeImport(baseIndex());
      const out = await svc.dryRun('invoices', invoices('12/15/2025'), {
        conversionDate: '12/31/2025',
      });
      expect(codes(out)).toEqual([]);
      const late = await svc.dryRun('invoices', invoices('01/02/2026'), {
        conversionDate: '12/31/2025',
      });
      expect(codes(late)).toEqual(['DATE_AFTER_CONVERSION']);
    });

    it('rejects a conversion date that is not a date with 400', async () => {
      const { svc } = makeImport(baseIndex());
      for (const resource of ['invoices', 'customers'] as const) {
        await expect(
          svc.dryRun(resource, invoices('12/15/2025'), {
            conversionDate: 'not-a-date',
          }),
        ).rejects.toMatchObject({
          errorType: 'CONVERSION_DATE_INVALID',
          httpStatus: 400,
        });
      }
    });

    it('rejects digit-only and out-of-range conversion dates with 400', async () => {
      const { svc } = makeImport(baseIndex());
      for (const conversionDate of [
        '20251231',
        '46022',
        '1899-12-31',
        '01/01/2101',
      ]) {
        await expect(
          svc.dryRun('invoices', invoices('12/15/2025'), { conversionDate }),
        ).rejects.toMatchObject({
          errorType: 'CONVERSION_DATE_INVALID',
          httpStatus: 400,
        });
      }
    });

    it('is required for invoices and bills, and only for them', async () => {
      const { svc, externalIds } = makeImport(baseIndex());
      for (const resource of ['invoices', 'bills'] as const) {
        for (const conversionDate of [undefined, '', '  ']) {
          await expect(
            svc.commit(resource, invoices('12/15/2025'), { conversionDate }),
          ).rejects.toMatchObject({
            errorType: 'CONVERSION_DATE_REQUIRED',
            httpStatus: 400,
          });
        }
      }
      expect(externalIds.upsert).not.toHaveBeenCalled();
      const out = await svc.dryRun(
        'customers',
        csv(['Customer', 'New Co']),
        {},
      );
      expect(out.errorRows).toBe(0);
    });
  });

  it('reuses a payment term another request created first (unique name race)', async () => {
    const lookups: any[] = [];
    const knex = () => (table: string) => {
      const q: any = {
        where: jest.fn((...args: any[]) => {
          lookups.push([table, ...args]);
          return q;
        }),
        first: jest.fn(async () => ({ id: 88, name: 'Net 45' })),
      };
      return q;
    };
    const { svc, profiles, paymentTerms } = makeImport(baseIndex(), knex);
    paymentTerms.createTerm.mockRejectedValueOnce(
      Object.assign(new Error('Duplicate entry'), {
        name: 'UniqueViolationError',
        nativeError: { code: 'ER_DUP_ENTRY', errno: 1062 },
      }),
    );
    const out = await svc.commit(
      'customers',
      csv(['Customer,Terms', 'Blue Door Studio,Net 45']),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0 });
    expect(lookups).toEqual([['obPaymentTerms', 'name', 'Net 45']]);
    expect(profiles.editProfile).toHaveBeenCalledWith(101, {
      paymentTermId: 88,
    });
  });

  it('still fails when creating a term fails for another reason', async () => {
    const knex = () => () => {
      const q: any = { where: () => q, first: async () => undefined };
      return q;
    };
    const { svc, paymentTerms } = makeImport(baseIndex(), knex);
    paymentTerms.createTerm.mockRejectedValueOnce(new Error('db down'));
    await expect(
      svc.commit(
        'customers',
        csv(['Customer,Terms', 'Blue Door Studio,Net 45']),
        {},
      ),
    ).rejects.toThrow('db down');
  });

  describe('external-id source', () => {
    it('defaults to qbo-csv and accepts qbo or a qbo- prefix', async () => {
      const { svc } = makeImport(baseIndex());
      const file = csv(['Customer', 'New Co']);
      expect((await svc.dryRun('customers', file, {})).source).toBe('qbo-csv');
      for (const source of ['qbo', 'qbo-csv', 'QBO-2025', ' qbo-file.1 ']) {
        const out = await svc.dryRun('customers', file, { source });
        expect(out.source).toBe(source.trim().toLowerCase());
      }
    });

    it('normalises the source to lower case so mixed case maps to one namespace', async () => {
      const { svc } = makeImport(baseIndex());
      const file = csv(['Customer', 'New Co']);
      for (const source of ['QBO-csv', 'Qbo-CSV', 'qbo-csv']) {
        expect((await svc.dryRun('customers', file, { source })).source).toBe(
          'qbo-csv',
        );
      }
      expect(migrationSource('QBO')).toBe('qbo');
    });

    it('accepts a 100-character source and rejects 101 characters with 400', async () => {
      const { svc, externalIds } = makeImport(baseIndex());
      const file = csv(['Customer', 'New Co']);
      const max = `qbo-${'a'.repeat(96)}`;
      expect(max).toHaveLength(100);
      expect(
        (await svc.dryRun('customers', file, { source: max })).source,
      ).toBe(max);
      await expect(
        svc.commit('customers', file, { source: `${max}b` }),
      ).rejects.toMatchObject({
        errorType: 'IMPORT_SOURCE_INVALID',
        httpStatus: 400,
      });
      expect(externalIds.upsert).not.toHaveBeenCalled();
      expect(externalIds.setExternalId).not.toHaveBeenCalled();
    });

    it('rejects a source outside the migration namespace with 400 before writing', async () => {
      const { svc, externalIds } = makeImport(baseIndex());
      const file = csv(['Customer', 'New Co']);
      for (const source of [
        'shop',
        'erp',
        'qbox',
        'qbo-',
        'qbo csv',
        'x-qbo',
      ]) {
        await expect(
          svc.commit('customers', file, { source }),
        ).rejects.toMatchObject({
          errorType: 'IMPORT_SOURCE_INVALID',
          httpStatus: 400,
        });
      }
      expect(externalIds.upsert).not.toHaveBeenCalled();
      expect(externalIds.setExternalId).not.toHaveBeenCalled();
    });
  });

  it('builds Parent:Child full names', () => {
    const rows = withFullNames(
      [
        { id: 1, name: 'A', p: null },
        { id: 2, name: 'B', p: 1 },
        { id: 3, name: 'C', p: 2 },
      ],
      (r) => r.p,
    );
    expect(rows.map((r) => r.fullName)).toEqual(['A', 'A:B', 'A:B:C']);
  });
});

/** A tiny knex stand-in: every query resolves to the rows the test hands it, in call order. */
function fakeKnex(results: any[][]) {
  const queue = [...results];
  const builder: any = {};
  const chain = () => builder;
  for (const m of [
    'where',
    'whereNot',
    'whereIn',
    'whereNotNull',
    'select',
    'orderBy',
    'groupBy',
    'sum',
    'first',
  ]) {
    builder[m] = jest.fn(chain);
  }
  builder.then = (resolve: any, reject: any) =>
    Promise.resolve(queue.shift() ?? []).then(resolve, reject);
  return () => () => builder;
}

describe('OpeningBalancesService', () => {
  const accounts = [
    {
      id: 1,
      name: 'Checking',
      slug: null,
      accountType: 'bank',
      parentAccountId: null,
    },
    {
      id: 7,
      name: 'Opening Balance Equity',
      slug: 'opening-balance-equity',
      accountType: 'equity',
      parentAccountId: null,
    },
  ];

  it('refuses to post when transactions are dated on or before the conversion date, unless forced', async () => {
    const upsert = jest.fn(async () => ({ id: 900, created: true }));
    const results = () => [
      accounts, // accounts
      [], // manual journal links
      [], // OBE balance
      [], // invoice links
      [], // bill links
      [{ referenceType: 'Expense', referenceId: 3, date: '2025-11-02' }], // conflicts
    ];
    const make = () =>
      new OpeningBalancesService(
        fakeKnex(results()) as any,
        { upsert } as any,
        {} as any,
      );
    const dto = {
      conversionDate: '2025-12-31',
      lines: [{ accountId: 1, debit: 100 }],
    };
    await expect(make().post(dto)).rejects.toMatchObject({
      errorType: 'CONVERSION_DATE_AFTER_TRANSACTIONS',
    });
    expect(upsert).not.toHaveBeenCalled();
    const out = await make().post({ ...dto, force: true });
    expect(out).toMatchObject({
      posted: true,
      journalId: 900,
      openingBalanceEquity: 100,
    });
    expect(out.lines).toEqual([
      { accountId: 1, accountName: 'Checking', debit: 100, credit: 0 },
      {
        accountId: 7,
        accountName: 'Opening Balance Equity',
        debit: 0,
        credit: 100,
      },
    ]);
  });

  it('rejects digit-only and out-of-range conversion dates with 400, naming both formats', async () => {
    for (const conversionDate of [
      '20251231',
      '46022',
      '1899-12-31',
      '2101-01-01',
    ]) {
      const svc = new OpeningBalancesService(
        fakeKnex([accounts, [], [], [], [], []]) as any,
        {} as any,
        {} as any,
      );
      await expect(
        svc.dryRun({ conversionDate, lines: [{ accountId: 1, debit: 1 }] }),
      ).rejects.toMatchObject({
        errorType: 'CONVERSION_DATE_INVALID',
        httpStatus: 400,
        message: expect.stringMatching(/YYYY-MM-DD.*MM\/DD\/YYYY/),
      });
    }
  });

  it('rejects a source outside the migration namespace with 400', async () => {
    const upsert = jest.fn();
    const svc = new OpeningBalancesService(
      fakeKnex([accounts, [], [], [], [], []]) as any,
      { upsert } as any,
      {} as any,
    );
    const dto = {
      conversionDate: '2025-12-31',
      lines: [{ accountId: 1, debit: 1 }],
      source: 'erp',
    };
    await expect(svc.dryRun(dto)).rejects.toMatchObject({
      errorType: 'IMPORT_SOURCE_INVALID',
      httpStatus: 400,
    });
    await expect(svc.post(dto)).rejects.toMatchObject({
      errorType: 'IMPORT_SOURCE_INVALID',
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('dry run lists errors instead of throwing', async () => {
    const svc = new OpeningBalancesService(
      fakeKnex([accounts, [], [], [], [], []]) as any,
      {} as any,
      {} as any,
    );
    const out = await svc.dryRun({
      conversionDate: '2025-12-31',
      lines: [
        { accountName: 'Nope', debit: 1 },
        { accountId: 1, debit: 5, credit: 5 },
      ],
    });
    expect(out.errors.map((e) => e.code)).toEqual([
      'ACCOUNT_NOT_FOUND',
      'LINE_BOTH_SIDES',
    ]);
  });
});
