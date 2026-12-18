import { describe, expect, it } from 'vitest';
import { camelize } from '@/lib/api/normalize';
import {
  checkRevalueForm,
  itemHref,
  kindLabel,
  lastMonthEnd,
  mapRealized,
  mapRevaluation,
  mapRevaluationList,
  mapUnrealized,
  realizedHref,
  realizedQuery,
  revaluationBody,
  revalueFormFrom,
  unrealizedQuery,
  type RawRealized,
  type RawUnrealized,
} from './fx-reval-model';

// Wire shapes as the engine sends them (snake_case), camelised like `request()` does.
const unrealizedWire = {
  as_of_date: '2026-11-30',
  currency_code: 'USD',
  rates: [
    { currency_code: 'GBP', rate: '1.270000000' },
    { currency_code: 'EUR', rate: '1.250000000' },
  ],
  items: [
    {
      kind: 'invoice',
      id: 7,
      number: 'INV-1',
      contact_id: 3,
      account_id: 12,
      currency_code: 'EUR',
      foreign_open: '150.000',
      booked_home: '165.000',
      rate: '1.250000000',
      revalued_home: '187.500',
      gain_loss: '22.500',
    },
    {
      kind: 'bill',
      id: 9,
      number: 'MV-1',
      contact_id: 4,
      account_id: 13,
      currency_code: 'EUR',
      foreign_open: '80',
      booked_home: '-88',
      rate: '1.25',
      revalued_home: '-100',
      gain_loss: '-12',
    },
    {
      kind: 'account',
      id: 21,
      number: null,
      contact_id: null,
      account_id: 21,
      currency_code: 'EUR',
      foreign_open: '50',
      booked_home: '57.5',
      rate: '1.25',
      revalued_home: '62.5',
      gain_loss: '5',
    },
  ],
  not_revalued: [
    {
      kind: 'account',
      id: 22,
      number: null,
      account_id: 22,
      currency_code: 'GBP',
      reason: 'Rows in another currency',
    },
  ],
  total: '15.500',
  posted: { id: 4, gain_loss: '15.5' },
};

describe('gain/loss reports and revaluation (M8-FX slice 4)', () => {
  it('maps the unrealized report: exact cents, canonical rates sorted by code, links', () => {
    const r = mapUnrealized(camelize<RawUnrealized>(unrealizedWire));
    expect(r.asOf).toBe('2026-11-30');
    expect(r.home).toBe('USD');
    expect(r.rates).toEqual([
      { currency: 'EUR', rate: '1.25' },
      { currency: 'GBP', rate: '1.27' },
    ]);
    expect(
      r.items.map((i) => [i.kindLabel, i.foreignOpen, i.bookedHome, i.rate, i.revaluedHome, i.gainLoss]),
    ).toEqual([
      ['Invoice', 15000, 16500, '1.25', 18750, 2250],
      ['Bill', 8000, -8800, '1.25', -10000, -1200],
      ['Bank or card account', 5000, 5750, '1.25', 6250, 500],
    ]);
    expect(r.items.map(itemHref)).toEqual(['/invoices/7', '/bills/9', '/register/21']);
    expect(r.notRevalued).toEqual([
      {
        key: 'account:22',
        kindLabel: 'Bank or card account',
        number: '',
        accountId: '22',
        currency: 'GBP',
        reason: 'Rows in another currency',
      },
    ]);
    expect(r.total).toBe(1550);
    expect(r.posted).toEqual({ id: '4', gainLoss: 1550 });
  });

  it('maps the realized report with a loss as a negative amount and links to the payment', () => {
    const raw = camelize<RawRealized>({
      from_date: '2026-01-01',
      to_date: '2026-12-31',
      currency_code: 'USD',
      total: '-1.000',
      by_type: [{ transaction_type: 'PaymentReceive', gain_loss: '-1' }],
      transactions: [
        {
          date: '2026-12-05',
          transaction_type: 'PaymentReceive',
          transaction_id: 11,
          transaction_number: 'P-2',
          gain_loss: '-1.00',
        },
      ],
    });
    const r = mapRealized(raw);
    expect(r.total).toBe(-100);
    expect(r.byType).toEqual([{ type: 'Payment', transactionType: 'PaymentReceive', gainLoss: -100 }]);
    expect(r.lines[0]).toEqual({
      date: '2026-12-05',
      type: 'Payment',
      transactionType: 'PaymentReceive',
      transactionId: '11',
      number: 'P-2',
      gainLoss: -100,
    });
    expect(realizedHref('PaymentReceive', '11')).toBe('/payments/11');
    expect(realizedHref('SomethingNew', '1')).toBeNull();
    expect(kindLabel('SomethingNew')).toBe('Something new');
  });

  it('reads the rates of a run as a list [{ currency_code, rate }], never a map', () => {
    const run = mapRevaluation(
      camelize({
        id: 4,
        date: '2026-11-30',
        reversal_date: '2026-12-01',
        status: 'posted',
        gain_loss: '15.500',
        rates: [{ currency_code: 'EUR', rate: '1.250000000' }],
        lines: unrealizedWire.items,
        voided_at: null,
      }),
    );
    expect(run).toMatchObject({
      id: '4',
      date: '2026-11-30',
      reversalDate: '2026-12-01',
      status: 'posted',
      gainLoss: 1550,
      rates: [{ currency: 'EUR', rate: '1.25' }],
      lineCount: 3,
      voidedAt: null,
    });
    // A map from an older build is not a list: no rates rather than e_u_r garbage.
    expect(
      mapRevaluation(camelize({ id: 1, date: '2026-10-31', rates: { e_u_r: '1.1' } } as never)).rates,
    ).toEqual([]);
  });

  it('lists the history newest first, voided runs marked', () => {
    const list = mapRevaluationList(
      camelize({
        revaluations: [
          { id: 1, date: '2026-10-31', status: 'voided', gain_loss: '3', voided_at: '2026-11-02T10:00:00Z' },
          { id: 2, date: '2026-11-30', status: 'posted', gain_loss: '-4.25' },
        ],
      }),
    );
    expect(list.map((r) => [r.id, r.status, r.gainLoss, r.voidedAt])).toEqual([
      ['2', 'posted', -425, null],
      ['1', 'voided', 300, '2026-11-02'],
    ]);
  });

  it('sends the create body with rates keyed by currency, as decimal strings', () => {
    expect(
      revaluationBody('2026-11-30', [
        { currency: 'eur', rate: '1.25' },
        { currency: 'GBP', rate: '1.270000001' },
      ]),
    ).toEqual({ date: '2026-11-30', rates: { EUR: '1.25', GBP: '1.270000001' } });
  });

  it('builds the report queries (rates in the engine’s EUR:1.25 form)', () => {
    expect(realizedQuery('2026-01-01', '2026-12-31')).toEqual({
      from_date: '2026-01-01',
      to_date: '2026-12-31',
    });
    expect(unrealizedQuery('2026-11-30')).toEqual({ as_of_date: '2026-11-30', rates: undefined });
    expect(
      unrealizedQuery('2026-11-30', [
        { currency: 'EUR', rate: '1.25' },
        { currency: 'gbp', rate: '1.27' },
      ]),
    ).toEqual({ as_of_date: '2026-11-30', rates: 'EUR:1.25,GBP:1.27' });
  });

  it('prefills Revalue now from the report and checks every rate', () => {
    const form = revalueFormFrom(mapUnrealized(camelize<RawUnrealized>(unrealizedWire)));
    expect(form).toEqual({
      date: '2026-11-30',
      rates: [
        { currency: 'EUR', text: '1.25' },
        { currency: 'GBP', text: '1.27' },
      ],
    });
    expect(checkRevalueForm({ ...form, rates: [{ currency: 'EUR', text: '1.3000' }] })).toEqual({
      ok: true,
      date: '2026-11-30',
      rates: [{ currency: 'EUR', rate: '1.3' }],
    });
    const bad = checkRevalueForm({
      date: '',
      rates: [
        { currency: 'EUR', text: '0' },
        { currency: 'GBP', text: '' },
        { currency: 'JPY', text: '1.0123456789' },
      ],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors).sort()).toEqual(['EUR', 'JPY', 'date']);
  });

  it('leaves a currency with a blank rate out of the request, as long as one remains', () => {
    expect(
      checkRevalueForm({
        date: '2026-11-30',
        rates: [
          { currency: 'EUR', text: '1.3' },
          { currency: 'GBP', text: '  ' },
        ],
      }),
    ).toEqual({ ok: true, date: '2026-11-30', rates: [{ currency: 'EUR', rate: '1.3' }] });
    const none = checkRevalueForm({
      date: '2026-11-30',
      rates: [
        { currency: 'EUR', text: '' },
        { currency: 'GBP', text: '' },
      ],
    });
    expect(none).toEqual({ ok: false, errors: { rates: 'Enter a rate for at least one currency.' } });
    expect(checkRevalueForm({ date: '2026-11-30', rates: [] }).ok).toBe(false);
  });

  it('defaults the as-of date to the last month end', () => {
    expect(lastMonthEnd('2026-12-15')).toBe('2026-11-30');
    expect(lastMonthEnd('2026-03-01')).toBe('2026-02-28');
    expect(lastMonthEnd('2026-01-10')).toBe('2025-12-31');
  });
});
