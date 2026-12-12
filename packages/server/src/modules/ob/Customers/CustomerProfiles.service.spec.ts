import { CustomerProfilesService } from './CustomerProfiles.service';

/** Minimal objection-like query builder that records calls. */
const builder = (rows: any[], calls: string[]) => {
  const b: any = {};
  ['select', 'where', 'whereIn', 'patch', 'insert'].forEach((m) => {
    b[m] = jest.fn(() => {
      calls.push(m);
      return b;
    });
  });
  b.forUpdate = jest.fn(() => {
    calls.push('forUpdate');
    return b;
  });
  b.findById = jest.fn(async (id: number) => rows.find((r) => r.id === id));
  b.first = jest.fn(async () => undefined);
  b.then = (res: any, rej: any) => Promise.resolve(rows).then(res, rej);
  return b;
};

const makeService = (profiles: any[], customers: any[], calls: string[]) => {
  const uow = { withTransaction: (fn: any) => fn('trx') };
  const paymentTerms = { getTerm: jest.fn() };
  const profileModel = () => ({
    query: () => {
      const b = builder(profiles, calls);
      b.findById = jest.fn(async (id: number) =>
        profiles.find((p) => p.customerId === id),
      );
      return b;
    },
  });
  const customerModel = () => ({ query: () => builder(customers, calls) });
  const invoiceModel = () => ({
    query: () => {
      const b = builder([], calls);
      b.whereNotNull = jest.fn(() => b);
      b.modify = jest.fn(() => b);
      return b;
    },
  });
  return new CustomerProfilesService(
    uow as any,
    paymentTerms as any,
    profileModel as any,
    customerModel as any,
    invoiceModel as any,
  );
};

const customers = [1, 2, 3].map((id) => ({
  id,
  displayName: `C${id}`,
  currencyCode: 'USD',
}));

describe('CustomerProfilesService hierarchy safety', () => {
  it('locks the profile rows before reading parents when reparenting', async () => {
    const calls: string[] = [];
    const svc = makeService([], customers, calls);
    jest.spyOn(svc, 'getProfile').mockResolvedValue({} as any);
    await svc.editProfile(2, { parentCustomerId: 1 } as any);
    const lockAt = calls.indexOf('forUpdate');
    expect(lockAt).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('insert')).toBeGreaterThan(lockAt);
  });

  it('getProfile terminates on a looped chain', async () => {
    const looped = [
      { customerId: 1, parentCustomerId: 2 },
      { customerId: 2, parentCustomerId: 1 },
    ];
    const svc = makeService(looped, customers, []);
    const r = await svc.getProfile(1);
    expect(r.depth).toBeLessThanOrEqual(64);
  });
});
