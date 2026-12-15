import { OB_BILLABLE_CHARGES_RELEASED } from '@/modules/ob/Billables/Billables.events';
import { MileageService } from './Mileage.service';

/**
 * M7-3d-c: a released trip charge follows the current billable rate again, and saving the
 * billable rate re-prices the trip charges in the same transaction as the setting.
 */
const trip = (over: Record<string, unknown> = {}) => ({
  id: 7,
  tripDate: '2025-02-03',
  vehicleId: 1,
  miles: '120.00',
  purposeType: 'business',
  purpose: null,
  customerId: 5,
  billable: true,
  ...over,
});

const setup = (opts: { trips: any[]; charges: any[]; rate: string }) => {
  const calls: any = { synced: [], storeTrx: [], saved: [], uowTrx: [] };
  const query = (rows: any[]) => (trx: any) => {
    const b: any = {
      whereIn: () => b,
      where: () => b,
      orderBy: () => b,
      forUpdate: () => b,
      then: (ok: any, ko: any) => Promise.resolve(rows).then(ok, ko),
    };
    b.trx = trx;
    return b;
  };
  const tripModel = () => ({ query: query(opts.trips) });
  const store = {
    values: { billable_rate_per_mile: opts.rate } as Record<string, any>,
    get: ({ key }: { key: string }) => store.values[key],
    set: ({ key, value }: { key: string; value: any }) => {
      store.values[key] = value;
    },
    save: async (trx: any) => calls.saved.push(trx),
  };
  const settingsStore = async (trx?: any) => {
    calls.storeTrx.push(trx);
    return store;
  };
  const uow = {
    withTransaction: async (work: any, outer?: any) => {
      const trx = outer ?? { id: 'trx' };
      calls.uowTrx.push(trx);
      return work(trx);
    },
  };
  const billableCharges = {
    charges: () => ({ query: query(opts.charges) }),
    syncCharges: async (type: string, desired: Map<number, any>, trx: any) =>
      calls.synced.push({ type, desired, trx }),
  };
  const svc = new MileageService(
    {} as any,
    (() => null) as any,
    tripModel as any,
    (() => null) as any,
    (() => null) as any,
    (() => null) as any,
    settingsStore as any,
    uow as any,
    { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    billableCharges as any,
  );
  return { svc, calls, store };
};

const released = (sourceType: string, sourceId: number) => ({
  id: sourceId + 100,
  sourceType,
  sourceId,
  status: 'billed',
  costAmount: 96,
});

describe('M7-3d-c released trip charges', () => {
  it('re-prices a released trip charge at the current rate, in the release transaction', async () => {
    const { svc, calls } = setup({
      trips: [trip()],
      charges: [{ ...released('trip', 7), status: 'unbilled' }],
      rate: '0.9000',
    });
    const trx = { id: 'void' } as any;
    await svc.onBillableChargesReleased({
      charges: [released('trip', 7)] as any,
      trx,
    });
    expect(calls.synced).toHaveLength(1);
    expect(calls.synced[0].trx).toBe(trx);
    expect(calls.synced[0].type).toBe('trip');
    // 120 mi x 0.90 = 108.00, the price the drawer shows today.
    expect(calls.synced[0].desired.get(7)).toMatchObject({
      sourceId: 7,
      costAmount: 108,
    });
    expect(calls.storeTrx).toEqual([trx]);
  });

  it('removes the released charge when the rate is cleared or the trip is no longer billable', async () => {
    const cleared = setup({ trips: [trip()], charges: [], rate: '' });
    await cleared.svc.onBillableChargesReleased({
      charges: [released('trip', 7)] as any,
      trx: {} as any,
    });
    expect(cleared.calls.synced[0].desired.get(7)).toBeNull();

    const personal = setup({
      trips: [trip({ purposeType: 'personal' })],
      charges: [],
      rate: '0.9000',
    });
    await personal.svc.onBillableChargesReleased({
      charges: [released('trip', 7)] as any,
      trx: {} as any,
    });
    expect(personal.calls.synced[0].desired.get(7)).toBeNull();
  });

  it('leaves expense and bill releases alone', async () => {
    const { svc, calls } = setup({ trips: [], charges: [], rate: '0.9' });
    await svc.onBillableChargesReleased({
      charges: [released('expense', 3), released('bill', 4)] as any,
      trx: {} as any,
    });
    expect(calls.synced).toEqual([]);
    expect(calls.storeTrx).toEqual([]);
  });

  it('listens to the billable release event', () => {
    const meta = Reflect.getMetadata(
      'EVENT_LISTENER_METADATA',
      MileageService.prototype.onBillableChargesReleased,
    );
    expect(meta).toEqual([
      {
        event: OB_BILLABLE_CHARGES_RELEASED,
        options: { suppressErrors: false },
      },
    ]);
  });
});

describe('M7-3d-c saving the billable rate', () => {
  it('saves the rate and re-prices the trip charges in one transaction', async () => {
    const { svc, calls } = setup({ trips: [trip()], charges: [], rate: '' });
    await svc.editSettings({ billableRatePerMile: 0.9 } as any);
    // One transaction: the re-price joins the one the setting is saved in.
    expect(new Set(calls.uowTrx).size).toBe(1);
    const trx = calls.uowTrx[0];
    expect(calls.saved).toEqual([trx]);
    expect(calls.synced).toHaveLength(1);
    expect(calls.synced[0].trx).toBe(trx);
    // The re-price reads the rate inside the transaction, so it sees the new value.
    expect(calls.storeTrx).toContain(trx);
    expect(calls.synced[0].desired.get(7)).toMatchObject({ costAmount: 108 });
  });
});
