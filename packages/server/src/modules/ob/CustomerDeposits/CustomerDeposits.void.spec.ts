import { CustomerDepositsService } from './CustomerDeposits.service';

/**
 * A receipt or a refund of a customer deposit can sit on a bank account, so its void follows the
 * same reconciliation rules as every other document.
 */
const query = (result: any, patches: any[]) => {
  const q: any = {};
  for (const m of [
    'findById',
    'whereNull',
    'whereIn',
    'forUpdate',
    'withGraphFetched',
  ]) {
    q[m] = () => q;
  }
  q.patch = (p: any) => {
    patches.push(p);
    return Promise.resolve(1);
  };
  q.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
  return q;
};

const DEPOSIT = {
  id: 5,
  customerId: 3,
  depositNumber: 'CD-1',
  depositDate: '2026-12-01',
  amount: 100,
  currencyCode: 'USD',
  exchangeRate: 1,
  depositAccountId: 10,
  liabilityAccountId: 20,
  voidedAt: null,
  allocations: [],
};
const REFUND = {
  id: 8,
  depositId: 5,
  type: 'refund',
  date: '2026-12-05',
  amount: 40,
  accountId: 10,
  invoiceId: null,
  voidedAt: null,
};
const ACCOUNTS = [
  { id: 10, accountNormal: 'debit' },
  { id: 20, accountNormal: 'credit' },
];

function setup(reconciliationId: number | null) {
  const calls: any[] = [];
  const patches: any[] = [];
  const model = (result: any) =>
    (() => ({ query: () => query(result, patches) })) as any;
  const svc = new CustomerDepositsService(
    { withTransaction: (fn: any) => fn({}) } as any,
    { get: () => 3 } as any,
    {} as any,
    { commit: async () => calls.push('commit') } as any,
    { transactionsLockingGuard: async () => undefined } as any,
    {} as any,
    { findLiveLine: async () => null } as any,
    model(DEPOSIT),
    model(REFUND),
    model(ACCOUNTS),
    model([]),
    model([]),
    model([]),
    {} as any,
    {
      findReconciliationId: async (type: string, id: number) => {
        calls.push(['find', type, id]);
        return reconciliationId;
      },
      untick: async (types: string[], id: number, rows: any[]) =>
        calls.push(['untick', types, id, rows.map((r) => r.accountId).sort()]),
    } as any,
  );
  // The reads that build the response are not under test.
  (svc as any).getDeposit = async () => DEPOSIT;
  return { svc, calls, patches };
}

const CASES = [
  {
    name: 'receipt',
    run: (svc: CustomerDepositsService) => svc.voidDeposit(5),
    type: 'CustomerDeposit',
    id: 5,
  },
  {
    name: 'receipt delete',
    run: (svc: CustomerDepositsService) => svc.deleteDeposit(5),
    type: 'CustomerDeposit',
    id: 5,
  },
  {
    name: 'refund',
    run: (svc: CustomerDepositsService) => svc.voidAllocation(8),
    type: 'CustomerDepositRefund',
    id: 8,
  },
];

describe('B1 customer deposit void and reconciliations', () => {
  it.each(CASES)(
    'refuses the $name while it is in a finished reconciliation',
    async ({ run, type, id }) => {
      const t = setup(7);
      await expect(run(t.svc)).rejects.toMatchObject({
        errorType: 'CUSTOMER_DEPOSIT_RECONCILED',
        payload: { reconciliationId: 7 },
      });
      expect(t.calls).toEqual([['find', type, id]]);
      expect(t.patches).toHaveLength(0);
    },
  );

  it.each(CASES)(
    'removes the ticks of the $name before reversing',
    async ({ run, type, id }) => {
      const t = setup(null);
      await run(t.svc);
      expect(t.calls).toEqual([
        ['find', type, id],
        ['untick', [type], id, [10, 20]],
        'commit',
      ]);
    },
  );
});
