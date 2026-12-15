import { buildOpenRowsReversal } from './LedgerReversal';
import { isBalanced, VOID_NOTE } from './VoidLedger';

const row = (over: Record<string, any>) => ({
  id: 1,
  accountId: 10,
  credit: 0,
  debit: 0,
  date: '2026-03-15',
  referenceType: 'InvoiceWriteOff',
  referenceId: 7,
  transactionType: 'InvoiceWriteOff',
  contactId: null,
  currencyCode: 'USD',
  exchangeRate: 1,
  index: 1,
  basis: 'accrual',
  account: { accountNormal: 'debit' },
  ...over,
});

// One write-off: Dr bad debt 100 / Cr A/R 100 (customer 3).
const writeoff = (firstId: number, date = '2026-03-15') => [
  row({ id: firstId, accountId: 40, debit: '100.000', credit: '0.000', date }),
  row({
    id: firstId + 1,
    accountId: 10,
    credit: '100.000',
    debit: '0.000',
    contactId: 3,
    date,
    account: { accountNormal: 'debit' },
  }),
];
// Its reversal as posted by a cancel.
const reversalOf = (firstId: number, date = '2026-03-15') => [
  row({ id: firstId, accountId: 40, credit: '100.000', debit: '0.000', date }),
  row({
    id: firstId + 1,
    accountId: 10,
    debit: '100.000',
    credit: '0.000',
    contactId: 3,
    date,
    note: VOID_NOTE,
  }),
];

describe('buildOpenRowsReversal (C1u PR 2)', () => {
  it('reverses a single pair like a void: sides swapped, same date and contact', () => {
    const out = buildOpenRowsReversal(writeoff(1) as any);
    expect(out).toHaveLength(2);
    const ar = out.find((e) => e.accountId === 10);
    const bad = out.find((e) => e.accountId === 40);
    expect(ar).toMatchObject({
      debit: 100,
      credit: 0,
      contactId: 3,
      date: '2026-03-15',
      transactionType: 'InvoiceWriteOff',
      transactionId: 7,
      note: VOID_NOTE,
      basis: 'accrual',
    });
    expect(bad).toMatchObject({ debit: 0, credit: 100 });
    expect(isBalanced(out)).toBe(true);
  });

  it('posts nothing when the rows already net to zero', () => {
    expect(
      buildOpenRowsReversal([...writeoff(1), ...reversalOf(3)] as any),
    ).toEqual([]);
  });

  it('reverses only the open pair after a repeated cycle', () => {
    // write-off (Mar 15) -> cancel -> write-off again (Apr 2) -> cancel
    const rows = [
      ...writeoff(1),
      ...reversalOf(3),
      ...writeoff(5, '2026-04-02'),
    ];
    const out = buildOpenRowsReversal(rows as any);
    expect(out).toHaveLength(2);
    expect(out.every((e) => e.date === '2026-04-02')).toBe(true);
    expect(out.find((e) => e.accountId === 10)).toMatchObject({
      debit: 100,
      credit: 0,
    });
    expect(isBalanced(out)).toBe(true);
  });

  it('nets rows separately per contact, date, item and tracking', () => {
    const rows = [
      row({ id: 1, accountId: 50, debit: '30.000', itemId: 1 }),
      row({ id: 2, accountId: 50, debit: '70.000', itemId: 2 }),
      row({ id: 3, accountId: 60, credit: '100.000' }),
    ];
    const out = buildOpenRowsReversal(rows as any, [
      { accountTransactionId: 1, categoryId: 9, optionId: 4 },
    ]);
    expect(out).toHaveLength(3);
    const item1 = out.find((e) => e.itemId === 1);
    expect(item1).toMatchObject({ credit: 30, debit: 0 });
    expect(item1.trackingCategories).toEqual([{ categoryId: 9, optionId: 4 }]);
    expect(out.find((e) => e.itemId === 2).trackingCategories).toBeUndefined();
    expect(isBalanced(out)).toBe(true);
  });

  it('nets in fixed point (no float drift)', () => {
    const rows = [
      row({ id: 1, accountId: 40, debit: '0.100' }),
      row({ id: 2, accountId: 40, debit: '0.200' }),
      row({ id: 3, accountId: 10, credit: '0.300' }),
    ];
    const out = buildOpenRowsReversal(rows as any);
    expect(out.find((e) => e.accountId === 40)).toMatchObject({
      credit: 0.3,
      debit: 0,
    });
  });

  it('keeps the cost flag and stamps the acting user', () => {
    const out = buildOpenRowsReversal(
      [
        row({ id: 1, accountId: 40, debit: '5.000', costable: 1 }),
        row({ id: 2, accountId: 10, credit: '5.000', costable: 1 }),
      ] as any,
      [],
      42,
    );
    expect(out.every((e) => e.costable === true && e.userId === 42)).toBe(true);
  });
  it('nets rows separately per full-precision exchange rate, tax rate and subtype', () => {
    const rows = [
      // Same 3-dp rate, different 9-dp rate: two open groups, not one.
      row({
        id: 1,
        accountId: 40,
        debit: '10.000',
        exchangeRate: '1.234500001',
      }),
      row({
        id: 2,
        accountId: 40,
        debit: '10.000',
        exchangeRate: '1.234500002',
      }),
      row({ id: 3, accountId: 50, debit: '5.000', taxRateId: 7 }),
      row({ id: 4, accountId: 50, debit: '5.000', taxRateId: 8 }),
      row({ id: 5, accountId: 60, debit: '1.000', transactionType: 'A' }),
      row({ id: 6, accountId: 60, debit: '1.000', transactionType: 'B' }),
      row({ id: 7, accountId: 10, credit: '32.000' }),
    ];
    const out = buildOpenRowsReversal(rows as any);
    expect(out).toHaveLength(7);
    expect(
      out
        .filter((e) => e.accountId === 40)
        .map((e) => e.exchangeRate)
        .sort(),
    ).toEqual([1.234500001, 1.234500002]);
    expect(
      out
        .filter((e) => e.accountId === 50)
        .map((e) => e.taxRateId)
        .sort(),
    ).toEqual([7, 8]);
    expect(
      out
        .filter((e) => e.accountId === 60)
        .map((e) => e.transactionSubType)
        .sort(),
    ).toEqual(['A', 'B']);
    expect(isBalanced(out)).toBe(true);
  });

  it('its own reversal (as stored) closes every group, whatever the rate format', () => {
    const rows = [
      row({
        id: 1,
        accountId: 40,
        debit: '10.000',
        exchangeRate: '1.234567891',
        taxRateId: 7,
        transactionType: 'A',
      }),
      row({ id: 2, accountId: 10, credit: '10.000', exchangeRate: 1 }),
    ];
    const reversal = buildOpenRowsReversal(rows as any);
    // Store the reversal the way the ledger writes it back (subtype -> transactionType column).
    const stored = reversal.map((e, i) =>
      row({
        id: 10 + i,
        accountId: e.accountId,
        debit: e.debit,
        credit: e.credit,
        exchangeRate: e.exchangeRate,
        taxRateId: e.taxRateId ?? null,
        transactionType: e.transactionSubType ?? null,
      }),
    );
    expect(buildOpenRowsReversal([...rows, ...stored] as any)).toEqual([]);
  });
});
