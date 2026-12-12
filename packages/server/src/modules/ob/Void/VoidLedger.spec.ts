import { buildVoidReversal, isBalanced, VOID_NOTE } from './VoidLedger';

const row = (over: Record<string, any>) => ({
  id: 1,
  accountId: 10,
  credit: 0,
  debit: 0,
  date: '2026-03-10',
  referenceType: 'SaleInvoice',
  referenceId: 7,
  transactionType: 'SaleInvoice',
  contactId: 3,
  currencyCode: 'USD',
  exchangeRate: 1,
  index: 1,
  account: { accountNormal: 'debit' },
  ...over,
});

describe('buildVoidReversal (A1)', () => {
  const invoice = [
    row({ id: 1, accountId: 10, debit: '100.000', credit: '0.000' }), // A/R
    row({
      id: 2,
      accountId: 20,
      credit: '100.000',
      debit: '0.000',
      contactId: null,
      account: { accountNormal: 'credit' },
    }), // Sales
  ];

  it('swaps debit and credit and keeps reference, date and contact', () => {
    const out = buildVoidReversal(invoice as any);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      accountId: 10,
      debit: 0,
      credit: 100,
      date: '2026-03-10',
      transactionType: 'SaleInvoice',
      transactionId: 7,
      contactId: 3,
      note: VOID_NOTE,
      accountNormal: 'debit',
    });
    expect(out[1]).toMatchObject({ accountId: 20, debit: 100, credit: 0 });
    expect(isBalanced(out)).toBe(true);
  });

  it('nets the original rows to zero per account', () => {
    const out = buildVoidReversal(invoice as any);
    const net = (acc: number) =>
      [...invoice, ...out]
        .filter((r: any) => r.accountId === acc)
        .reduce((s, r: any) => s + Number(r.debit) - Number(r.credit), 0);
    expect(net(10)).toBe(0);
    expect(net(20)).toBe(0);
  });

  it('reverses costable rows and keeps them costable (the cost job deletes originals and reversals together)', () => {
    const out = buildVoidReversal([
      ...invoice,
      row({ id: 3, accountId: 30, debit: 60, costable: true, basis: 'cash' }),
      row({ id: 4, accountId: 40, credit: 60, costable: 1, basis: 'cash' }),
    ] as any);
    expect(out.map((e) => e.accountId)).toEqual([10, 20, 30, 40]);
    expect(out.map((e) => e.costable)).toEqual([false, false, true, true]);
    expect(out[2]).toMatchObject({ credit: 60, debit: 0, basis: 'cash' });
    expect(isBalanced(out)).toBe(true);
  });

  it('copies tracking categories onto the reversal row', () => {
    const out = buildVoidReversal(invoice as any, [
      { accountTransactionId: 2, categoryId: 5, optionId: 9 },
    ]);
    expect(out[0].trackingCategories).toBeUndefined();
    expect(out[1].trackingCategories).toEqual([{ categoryId: 5, optionId: 9 }]);
  });

  it('keeps fixed-point precision (no float drift)', () => {
    const out = buildVoidReversal([
      row({ id: 1, debit: '0.1' }),
      row({ id: 2, debit: '0.2' }),
      row({ id: 3, credit: '0.3' }),
    ] as any);
    expect(isBalanced(out)).toBe(true);
  });

  it('detects an unbalanced source ledger', () => {
    const out = buildVoidReversal([row({ id: 1, debit: 100 })] as any);
    expect(isBalanced(out)).toBe(false);
  });

  it('drops zero rows and keeps currency and exchange rate', () => {
    const out = buildVoidReversal([
      row({ id: 1, debit: 0, credit: 0 }),
      row({ id: 2, debit: 50, currencyCode: 'EUR', exchangeRate: '1.1' }),
    ] as any);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ currencyCode: 'EUR', exchangeRate: 1.1 });
  });
});
