import knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { ClsServiceManager, CLS_REQ } from 'nestjs-cls';
import { BaseModel } from '@/models/Model';
import {
  LedgerDimensionQueryBuilder,
  OB_DIMENSION_FILTER_KEY,
  documentDimensionQueryBuilder,
  ensureDimensionFilterResolved,
  withReportDimensionFilter,
} from './reportDimensionScope';

const db = knex({
  client: 'mysql2',
  ...knexSnakeCaseMappers({ upperCase: true }),
});
afterAll(() => db.destroy());

class Txn extends BaseModel {
  static tableName = 'accounts_transactions';
  static QueryBuilder = LedgerDimensionQueryBuilder;
}
class Invoice extends BaseModel {
  static tableName = 'sales_invoices';
  static QueryBuilder = documentDimensionQueryBuilder('SaleInvoice');
}
const BoundTxn = Txn.bindKnex(db);
const BoundInvoice = Invoice.bindKnex(db);
const sql = (q: any) => q.toKnexQuery().toString();
const cls = ClsServiceManager.getClsService();

const inRequest = <T>(req: any, fn: () => T) =>
  cls.run(() => {
    cls.set(CLS_REQ, req);
    return fn();
  });

describe('report dimension scope', () => {
  it('does nothing outside a request or without filter params', () => {
    expect(sql(BoundTxn.query())).not.toContain('DIM_T');
    inRequest(
      {
        method: 'GET',
        originalUrl: '/api/reports/trial-balance-sheet',
        query: {},
      },
      () => expect(sql(BoundTxn.query())).not.toContain('DIM_T'),
    );
  });

  it('filters ledger SELECTs on report requests with class/location params', () => {
    inRequest(
      {
        method: 'GET',
        originalUrl: '/api/reports/general-ledger?classIds[]=3',
        query: { classIds: ['3'] },
      },
      () => {
        const select = sql(BoundTxn.query().where('accountId', 1));
        expect(select).toContain('`DIM_T`.`OPTION_ID` IN (3)');
        expect(select.match(/DIM_T`\.`OPTION_ID` IN/g)).toHaveLength(1);
        // a clone keeps one condition, not two
        expect(
          sql(BoundTxn.query().clone()).match(/DIM_T`\.`OPTION_ID` IN/g),
        ).toHaveLength(1);
        // writes are never filtered
        expect(sql(BoundTxn.query().where('id', 1).delete())).not.toContain(
          'DIM_T',
        );
        expect(
          sql(
            BoundTxn.query()
              .where('id', 1)
              .patch({ note: 'x' } as any),
          ),
        ).not.toContain('DIM_T');
      },
    );
  });

  it('ignores params on non-report routes and non-GET requests', () => {
    inRequest(
      {
        method: 'GET',
        originalUrl: '/api/sale-invoices',
        query: { classIds: ['3'] },
      },
      () => expect(sql(BoundTxn.query())).not.toContain('DIM_T'),
    );
    inRequest(
      {
        method: 'POST',
        originalUrl: '/api/reports/x',
        query: { classIds: ['3'] },
      },
      () => expect(sql(BoundTxn.query())).not.toContain('DIM_T'),
    );
  });

  it('an explicit filter wins and is restored afterwards', async () => {
    await cls.run(async () => {
      const inside = await withReportDimensionFilter(
        { optionIds: [], unassignedCategoryIds: [1] },
        async () => sql(BoundTxn.query()),
      );
      expect(inside).toContain('NOT EXISTS');
      expect(cls.get(OB_DIMENSION_FILTER_KEY)).toBeUndefined();
      const none = await withReportDimensionFilter(null, async () =>
        sql(BoundTxn.query()),
      );
      expect(none).not.toContain('DIM_');
    });
  });

  it('filters documents through their ledger rows', () => {
    inRequest(
      {
        method: 'GET',
        originalUrl: '/api/reports/receivable-aging-summary',
        query: { location_ids: '7' },
      },
      () =>
        expect(sql(BoundInvoice.query())).toContain(
          "`DIM_AT`.`REFERENCE_TYPE` = 'SaleInvoice' AND `DIM_AT`.`REFERENCE_ID` = `SALES_INVOICES`.`ID`",
        ),
    );
  });
  it('resolves options once per request, binds the count, rejects unknown ids', async () => {
    const req = {
      method: 'GET',
      originalUrl: '/api/reports/profit-loss-sheet',
      query: { class_ids: ['3'], location_ids: ['7'] },
    };
    await cls.run(async () => {
      cls.set(CLS_REQ, req);
      const lookup = jest.fn(async () => [
        { id: 3, categoryId: 1 },
        { id: 7, categoryId: 2 },
      ]);
      await ensureDimensionFilterResolved(lookup);
      await ensureDimensionFilterResolved(lookup);
      expect(lookup).toHaveBeenCalledTimes(1);
      const select = sql(BoundTxn.query());
      expect(select).toContain('IN (3, 7)) = 2');
      expect(select).not.toContain('DIM_O');
    });
    await cls.run(async () => {
      cls.set(CLS_REQ, { ...req, query: { class_ids: ['999'] } });
      await expect(
        ensureDimensionFilterResolved(async () => []),
      ).rejects.toMatchObject({ errorType: 'TRACKING_OPTION_NOT_FOUND' });
      expect(sql(BoundTxn.query())).toContain('1 = 0');
    });
  });

  it('applies the condition once on clones of clones', () => {
    inRequest(
      {
        method: 'GET',
        originalUrl: '/api/reports/x',
        query: { classIds: ['3'] },
      },
      () => {
        const q = BoundTxn.query().where('accountId', 1);
        expect(
          sql(q.clone().clone()).match(/DIM_T`\.`OPTION_ID` IN/g),
        ).toHaveLength(1);
      },
    );
  });
});
