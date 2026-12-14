import { toMilli } from './money';
import { AccountInfo, LedgerRow } from './report.types';
import { buildContactSummary, matchesContactFilter } from './contactSummary';

const ACCOUNTS = new Map<number, AccountInfo>([
  [
    1,
    {
      id: 1,
      name: 'Sales',
      accountType: 'income',
      normal: 'credit',
      parentAccountId: null,
    },
  ],
]);

const row = (
  id: number,
  credit: string,
  contact: [number, string, 'customer' | 'vendor'] | null,
): LedgerRow => ({
  id,
  date: '2026-12-01',
  accountId: 1,
  referenceType: 'SaleInvoice',
  referenceId: id,
  debit: 0n,
  credit: toMilli(credit),
  contactId: contact?.[0] ?? null,
  contactName: contact?.[1] ?? null,
  contactKind: contact?.[2] ?? null,
});

const ROWS = [
  row(1, '1800', [10, 'Smith Wedding', 'customer']),
  row(2, '135.30', [10, 'Smith Wedding', 'customer']),
  row(3, '40', [11, 'Bay Gala', 'customer']),
  row(4, '5', [20, 'Tent Supply Co', 'vendor']),
  row(5, '1', null),
];

describe('C3 contact summary', () => {
  it('one row per customer, vendors and blanks in Not specified, total = income', () => {
    const res = buildContactSummary(ROWS, ACCOUNTS, 'customer', {
      label: 'Customer',
      drill: { fromDate: '2026-12-01', toDate: '2026-12-31' },
      accountIds: [1],
    });
    expect(res.rows.map((r) => [r.id, r.cells.total])).toEqual([
      ['contact_11', 40],
      ['contact_10', 1935.3],
      ['not_specified', 6],
      ['grand_total', 1981.3],
    ]);
    expect(res.rows[1].drill?.total).toEqual({
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      accountIds: [1],
      contactIds: [10],
      contactKind: 'customer',
    });
    expect(res.rows[2].drill?.total.contactIds).toEqual([0]);
  });

  it('drill filter: 0 = no contact of the kind', () => {
    const pick = (ids: number[] | undefined, kind?: 'customer') =>
      ROWS.filter((r) => matchesContactFilter(r, ids, kind)).map((r) => r.id);
    expect(pick([10], 'customer')).toEqual([1, 2]);
    expect(pick([0], 'customer')).toEqual([4, 5]);
    expect(pick(undefined)).toEqual([1, 2, 3, 4, 5]);
    expect(pick(undefined, 'customer')).toEqual([1, 2, 3]);
  });
});
