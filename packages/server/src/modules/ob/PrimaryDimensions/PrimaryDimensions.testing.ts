import { PrimaryDimensionsService } from './PrimaryDimensions.service';

export const PRIMARY_BRANCH = 3;
export const PRIMARY_WAREHOUSE = 8;

/** A thenable query stub: builder calls are recorded and return itself; `first()` and awaiting resolve `result`. */
const stubQuery = (result: unknown) => {
  const b: any = { calls: [] as [string, unknown[]][] };
  for (const m of ['where', 'orderBy'])
    b[m] = (...args: unknown[]) => {
      b.calls.push([m, args]);
      return b;
    };
  b.first = () => Promise.resolve(result);
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

/**
 * Test helper: a real PrimaryDimensionsService over stubbed settings and models. Off by default (the
 * service then changes nothing). `existing` is the GL row the ledger lookup finds for a document (a void
 * or re-post); leave it out for a new document.
 */
export const primaryDimensionsFor = (
  opts: {
    branches?: boolean;
    warehouses?: boolean;
    existing?: { branchId: number | null };
  } = {},
) => {
  const branchQuery = stubQuery({ id: PRIMARY_BRANCH });
  const ledgerQuery = stubQuery(opts.existing);
  const service = new PrimaryDimensionsService(
    {
      isMultiBranchesActive: async () => (opts.branches ? 1 : undefined),
    } as any,
    {
      isMultiWarehousesActive: async () => (opts.warehouses ? 1 : undefined),
    } as any,
    (() => ({ query: () => branchQuery })) as any,
    (() => ({ query: () => stubQuery({ id: PRIMARY_WAREHOUSE }) })) as any,
    (() => ({ query: () => ledgerQuery })) as any,
  );
  return { service, branchQuery, ledgerQuery };
};
