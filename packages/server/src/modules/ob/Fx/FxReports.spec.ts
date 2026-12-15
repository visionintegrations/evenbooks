import { realizedGainLoss, unrealizedGainLoss } from './fx-reports';
import { documentItem, revalueItems } from './fx-revaluation';

/** Evenbooks M8-FX slice 1b: realized and unrealized gain/loss reports. */
describe('realizedGainLoss', () => {
  const rows = [
    {
      date: '2026-12-01',
      transactionType: 'PaymentReceive',
      transactionId: 1,
      transactionNumber: 'PR-1',
      debit: 1.8,
      credit: 0,
    },
    {
      date: '2026-12-02',
      transactionType: 'PaymentReceive',
      transactionId: 2,
      transactionNumber: 'PR-2',
      debit: 0,
      credit: 0.8,
    },
    {
      date: '2026-12-03',
      transactionType: 'BillPayment',
      transactionId: 3,
      debit: 0,
      credit: 1,
    },
    {
      date: '2026-12-31',
      transactionType: 'ObFxRevaluation',
      transactionId: 4,
      debit: 0,
      credit: 10.5,
    },
    {
      date: '2027-01-01',
      transactionType: 'ObFxRevaluationReversal',
      transactionId: 4,
      debit: 10.5,
      credit: 0,
    },
  ];

  it('gain = credit - debit, split by transaction type, revaluations excluded', () => {
    const report = realizedGainLoss(rows);
    expect(report.total).toBe(0);
    expect(report.byType).toEqual([
      { transactionType: 'BillPayment', gainLoss: 1 },
      { transactionType: 'PaymentReceive', gainLoss: -1 },
    ]);
    expect(report.transactions.map((t) => t.transactionId)).toEqual([1, 2, 3]);
    expect(report.transactions[0].gainLoss).toBe(-1.8);
  });

  it('manual journals on Exchange Gain or Loss are their own type (not a settlement)', () => {
    const report = realizedGainLoss([
      ...rows,
      {
        date: '2026-12-04',
        transactionType: 'Journal',
        transactionId: 9,
        transactionNumber: 'MJ-9',
        debit: 0,
        credit: 2,
      },
    ]);
    expect(report.byType).toContainEqual({
      transactionType: 'ManualJournal',
      gainLoss: 2,
    });
    expect(
      report.transactions.find((t) => t.transactionId === 9),
    ).toMatchObject({
      transactionType: 'ManualJournal',
    });
  });

  it('nets one transaction posted in several rows', () => {
    const report = realizedGainLoss([
      { ...rows[0], debit: 0.1, credit: 0 },
      { ...rows[0], debit: 0.2, credit: 0 },
    ]);
    expect(report.transactions).toHaveLength(1);
    expect(report.total).toBe(-0.3);
  });
});

describe('unrealizedGainLoss', () => {
  const lines = revalueItems(
    [
      documentItem('invoice', {
        id: 1,
        accountId: 11,
        accountNormal: 'debit',
        currencyCode: 'EUR',
        total: 200,
        rate: 1.1,
        payments: [50],
      }),
      documentItem('bill', {
        id: 2,
        accountId: 12,
        accountNormal: 'credit',
        currencyCode: 'EUR',
        total: 80,
        rate: 1.1,
      }),
    ],
    { EUR: '1.25' },
  );

  it('lists each item and totals the gain/loss exactly', () => {
    const report = unrealizedGainLoss(
      '2026-12-31',
      { EUR: '1.25' },
      lines,
      null,
    );
    expect(report.items.map((i) => i.gainLoss)).toEqual([22.5, -12]);
    expect(report.total).toBe(10.5);
    expect(report.posted).toBeNull();
  });

  it('returns the rates as a list, so the wire serializer cannot rewrite currency codes (EUR -> e_u_r)', () => {
    const report = unrealizedGainLoss(
      '2026-12-31',
      { USD: '0.9', EUR: '1.25' },
      lines,
      null,
    );
    expect(report.rates).toEqual([
      { currencyCode: 'EUR', rate: '1.25' },
      { currencyCode: 'USD', rate: '0.9' },
    ]);
  });

  it('shows the posted run of that date next to the computation', () => {
    const report = unrealizedGainLoss('2026-12-31', { EUR: '1.25' }, lines, {
      id: 4,
      gainLoss: 10.5,
    });
    expect(report.posted).toEqual({ id: 4, gainLoss: 10.5 });
    expect(report.posted.gainLoss).toBe(report.total);
  });
});
