import { LedgerRowsReader } from '../LedgerRowsReader.service';
import { ReportBuilderService } from './ReportBuilder.service';
import { buildCatalogue } from './catalogue';
import { BUILDER_LIMITS, ReportSpec, validateSpec } from './spec';

/** A Knex/Objection-like query builder whose terminal await yields `raw`. */
function fakeQuery(raw: unknown[], seen: { limit?: number; timeout?: number }) {
  const qb: any = {
    onBuildKnex: () => qb,
    select: () => qb,
    orderBy: () => qb,
    limit: (n: number) => {
      seen.limit = n;
      return qb;
    },
    timeout: (ms: number) => {
      seen.timeout = ms;
      return qb;
    },
    then: (
      resolve: (v: unknown[]) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(raw).then(resolve, reject),
  };
  return qb;
}

const spec = (raw: object): ReportSpec => {
  const res = validateSpec(
    { source: 'transactions', columns: ['date', 'account', 'amount'], ...raw },
    (s) => buildCatalogue(s, []),
  );
  if ('error' in res) throw new Error(res.message);
  return res.spec;
};

describe('M7.4d builder 50,000-row cap', () => {
  it('readForBuilder asks for one row more than the limit and flags the overflow', async () => {
    const reader = Object.create(LedgerRowsReader.prototype) as any;
    const seen: { limit?: number; timeout?: number } = {};
    reader.ledgerQuery = () => fakeQuery([1, 2, 3, 4], seen);
    reader.toLedgerRows = async (raw: unknown[]) => raw;

    const over = await reader.readForBuilder({ basis: 'accrual' }, () => {}, {
      limit: 3,
      timeoutMs: 20_000,
    });
    expect(seen).toEqual({ limit: 4, timeout: 20_000 });
    expect(over).toEqual({ rows: [1, 2, 3], overflow: true });

    reader.ledgerQuery = () => fakeQuery([1, 2, 3], seen);
    const exact = await reader.readForBuilder({ basis: 'accrual' }, () => {}, {
      limit: 3,
      timeoutMs: 20_000,
    });
    expect(exact).toEqual({ rows: [1, 2, 3], overflow: false });
  });

  const service = (
    overflow: boolean,
    seen: { limit?: number; timeoutMs?: number },
  ) => {
    const empty = () => ({
      query: () => {
        const q: any = {
          where: () => q,
          orderBy: () => q,
          then: (r: any) => Promise.resolve([]).then(r),
        };
        return q;
      },
    });
    const reader = {
      accounts: async () => new Map(),
      readForBuilder: async (
        _f: unknown,
        _a: unknown,
        opts: { limit: number; timeoutMs: number },
      ) => {
        seen.limit = opts.limit;
        seen.timeoutMs = opts.timeoutMs;
        return { rows: [], overflow };
      },
    };
    return new ReportBuilderService(
      reader as any,
      { resolve: async () => 'accrual' } as any,
      {
        getSettings: async () => ({
          classCategoryId: null,
          locationCategoryId: null,
        }),
      } as any,
      empty as any,
      empty as any,
      empty as any,
      empty as any,
      empty as any,
    );
  };

  it('refuses a transactions report past 50,000 lines with REPORT_TOO_LARGE', async () => {
    const seen: { limit?: number; timeoutMs?: number } = {};
    const err = await service(true, seen)
      .run(spec({}), undefined)
      .catch((e) => e);
    expect(BUILDER_LIMITS.MAX_ROWS).toBe(50_000);
    expect(seen).toEqual({
      limit: 50_000,
      timeoutMs: BUILDER_LIMITS.TIMEOUT_MS,
    });
    expect(err.errorType).toBe('REPORT_TOO_LARGE');
    expect(err.getStatus()).toBe(400);
    expect(err.payload).toEqual({ maxRows: 50_000 });
  });

  it('runs a report that stays under the cap', async () => {
    const seen: { limit?: number; timeoutMs?: number } = {};
    const res = await service(false, seen).run(spec({}), undefined);
    expect(seen.limit).toBe(50_000);
    expect(res).toBeDefined();
  });
});
