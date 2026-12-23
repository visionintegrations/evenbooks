import {
  TripListRow,
  parseTripColumnFilters,
  viewTrips,
} from './tripList.utils';

const row = (id: number, over: Partial<TripListRow> = {}): TripListRow => ({
  id,
  tripDate: '2026-03-01',
  vehicleName: 'Delivery van',
  purposeType: 'business',
  miles: 10,
  purpose: null,
  customerName: null,
  billingStatus: 'not_billable',
  deduction: 7,
  ...over,
});

const rows = [
  row(3, { tripDate: '2026-03-03', miles: 9.5, vehicleName: 'car' }),
  row(2, { tripDate: '2026-03-02', miles: 100, deduction: null }),
  row(1, {
    purpose: 'Site VISIT',
    customerName: 'Cedar Hall',
    billingStatus: 'unbilled',
    purposeType: 'personal',
  }),
];

const ids = (q: Parameters<typeof viewTrips>[1]) =>
  viewTrips(rows, q).map((r) => r.id);
const filtered = (f: object) =>
  ids({ filters: parseTripColumnFilters(JSON.stringify(f)) });

describe('trip list column sort and filter', () => {
  it('keeps the given order with no sort or filter', () => {
    expect(ids({})).toEqual([3, 2, 1]);
  });

  it('sorts numbers as numbers and text without case, either way', () => {
    expect(ids({ sort: 'miles' })).toEqual([3, 1, 2]);
    expect(ids({ sort: 'miles', direction: 'desc' })).toEqual([2, 1, 3]);
    expect(ids({ sort: 'vehicle' })).toEqual([3, 2, 1]);
  });

  it('puts an empty value first ascending and keeps ties in the given order', () => {
    expect(ids({ sort: 'deduction' })).toEqual([2, 3, 1]);
    expect(ids({ sort: 'purposeType' })).toEqual([3, 2, 1]);
  });

  it('filters text, choices, numbers and dates, and combines them', () => {
    expect(filtered({ purpose: { value: ' visit ' } })).toEqual([1]);
    expect(filtered({ customer: { value: 'cedar' } })).toEqual([1]);
    expect(filtered({ billing: { value: 'unbilled' } })).toEqual([1]);
    expect(filtered({ purposeType: { value: 'business' } })).toEqual([3, 2]);
    expect(filtered({ miles: { from: '9.5', to: '10' } })).toEqual([3, 1]);
    expect(filtered({ deduction: { from: '0' } })).toEqual([3, 1]);
    expect(filtered({ date: { from: '2026-03-02' } })).toEqual([3, 2]);
    expect(
      filtered({ date: { to: '2026-03-02' }, miles: { from: '50' } }),
    ).toEqual([2]);
  });

  it('refuses unknown columns and malformed filters', () => {
    for (const bad of [
      'nope',
      '[]',
      'null',
      '{"id":{"value":"1"}}',
      '{"__proto__":{"value":"1"}}',
      '{"constructor":{"value":"1"}}',
      '{"miles":{"value":"1"}}',
      '{"miles":{"from":"abc"}}',
      '{"miles":{"from":1}}',
      '{"date":{"from":"03/01/2026"}}',
      '{"purpose":{"from":"1"}}',
      '{"purpose":{}}',
      '{"purpose":"x"}',
    ]) {
      expect(() => parseTripColumnFilters(bad)).toThrow();
    }
  });
});
