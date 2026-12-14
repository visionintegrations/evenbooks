import request = require('supertest');
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import { LedgerRowsReader } from '../src/modules/ob/Reports/LedgerRowsReader.service';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

// Evenbooks C3: the transaction report caps its lines in the database (LIMIT + COUNT).

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const DATES = ['2034-03-03', '2034-03-01', '2034-03-02'];

let accountId: number;

/** Runs `fn` in this organization's tenant context, as a report request would. */
const inTenant = <T>(fn: () => Promise<T>): Promise<T> => {
  const cls = app.get(ClsService);
  return cls.runWith({ organizationId: orgainzationId } as any, async () => {
    await cls.resolveProxyProviders();
    return fn();
  }) as Promise<T>;
};

describe('C3 transaction report line cap (e2e)', () => {
  beforeAll(async () => {
    const account = await authed(api().post('/accounts')).send({
      name: `C3 cap ${Date.now()}-${faker.string.alphanumeric({ length: 4 })}`,
      accountType: 'expense',
    });
    expect(account.status).toBe(201);
    accountId = account.body.id;

    for (const date of DATES) {
      const res = await authed(api().post('/manual-journals')).send({
        date,
        reference: faker.string.uuid(),
        journalNumber: faker.string.uuid(),
        publish: true,
        entries: [
          { index: 1, debit: 10, credit: 0, accountId },
          { index: 2, debit: 0, credit: 10, accountId: 1003 },
        ],
      });
      expect(res.status).toBe(201);
    }
  });

  it('below the cap returns every line in date order with drill-down links', async () => {
    const res = await authed(
      api().get(
        `/ob/reports/transactions?fromDate=2034-03-01&toDate=2034-03-31&groupBy=none&accountIds=${accountId}`,
      ),
    );
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.truncated).toBeUndefined();
    const data = body.rows.filter((r: any) => r.row_type === 'data');
    expect(data.map((r: any) => r.cells.date)).toEqual([
      '2034-03-01',
      '2034-03-02',
      '2034-03-03',
    ]);
    expect(data.every((r: any) => r.link?.reference_type)).toBe(true);
    const grand = body.rows.find((r: any) => r.row_type === 'grand_total');
    expect(grand.cells.amount).toBe(30);
  });

  it('the database query returns at most the limit, in date order, with the full count', async () => {
    const reader = app.get(LedgerRowsReader, { strict: false });
    const filter = {
      fromDate: '2034-03-01',
      toDate: '2034-03-31',
      basis: 'accrual' as const,
      accountIds: [accountId],
      dimension: null,
    };
    const first = await inTenant(() => reader.readFirst(filter, 2));
    expect(first.total).toBe(3);
    expect(first.rows.map((r) => r.date)).toEqual(['2034-03-01', '2034-03-02']);

    const all = await inTenant(() => reader.readFirst(filter, 10));
    expect(all.total).toBe(3);
    expect(all.rows).toHaveLength(3);

    const active = await inTenant(() => reader.accountIdsWithLines(filter));
    expect([...active]).toEqual([accountId]);
  });
});
