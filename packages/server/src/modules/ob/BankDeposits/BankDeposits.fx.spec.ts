import { normalizeLedgerEntries } from '@/modules/ob/Fx/LedgerBalanceGuard';
import { buildBankDepositEntries } from './BankDeposits.utils';
import {
  assertDepositAccountCurrencies,
  assertDepositItemCurrency,
  depositLineHome,
} from './BankDeposits.fx';

/**
 * Evenbooks M8-FX slice 3: bank deposits into a foreign bank account.
 * Selected payments/receipts must be in the deposit account's currency and
 * leave Undeposited Funds at the home value they went in with (their own
 * rate); added lines and cash back convert at the deposit's rate. The
 * deposit account takes the sum, so the entry balances in home.
 */
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M8-FX deposit currencies', () => {
  it('a foreign deposit takes only items in its currency', () => {
    expect(
      codeOf(() => assertDepositItemCurrency('EUR', 'EUR', 'USD')),
    ).toBeNull();
    expect(codeOf(() => assertDepositItemCurrency('USD', 'EUR', 'USD'))).toBe(
      'CURRENCY_MISMATCH',
    );
    expect(codeOf(() => assertDepositItemCurrency('GBP', 'EUR', 'USD'))).toBe(
      'CURRENCY_MISMATCH',
    );
  });

  it('a home deposit takes home and foreign items (they sit in Undeposited Funds at home value)', () => {
    expect(
      codeOf(() => assertDepositItemCurrency('EUR', 'USD', 'USD')),
    ).toBeNull();
    expect(
      codeOf(() => assertDepositItemCurrency(null, 'USD', 'USD')),
    ).toBeNull();
  });

  it('a foreign line account or cash-back account must be in the deposit currency', () => {
    const accounts = [
      { id: 5, currencyCode: 'USD' },
      { id: 6, currencyCode: 'EUR' },
      { id: 7, currencyCode: 'GBP' },
      { id: 8, currencyCode: null },
    ];
    // Home deposit: a foreign line account is refused, naming its role.
    expect(() =>
      assertDepositAccountCurrencies(accounts, [6], [], 'USD', 'USD'),
    ).toThrow(expect.objectContaining({ errorType: 'CURRENCY_MISMATCH' }));
    try {
      assertDepositAccountCurrencies(accounts, [5], [7], 'USD', 'USD');
    } catch (e: any) {
      expect(e.payload).toMatchObject({
        field: 'cash_back_account_id',
        accountId: 7,
        currencyCode: 'GBP',
      });
    }
    // EUR deposit: EUR or home accounts are fine, GBP is not.
    expect(
      codeOf(() =>
        assertDepositAccountCurrencies(accounts, [5, 6, 8], [6], 'EUR', 'USD'),
      ),
    ).toBeNull();
    expect(
      codeOf(() =>
        assertDepositAccountCurrencies(accounts, [7], [], 'EUR', 'USD'),
      ),
    ).toBe('CURRENCY_MISMATCH');
    expect(
      codeOf(() =>
        assertDepositAccountCurrencies(accounts, [], [7], 'EUR', 'USD'),
      ),
    ).toBe('CURRENCY_MISMATCH');
  });
});

describe('M8-FX foreign deposit journal', () => {
  const deposit = {
    id: 3,
    depositAccountId: 1,
    depositDate: '2026-12-15',
    currencyCode: 'EUR',
    exchangeRate: '1.15',
    foreign: true,
    total: 235,
    cashBackAccountId: 9,
    cashBackAmount: 15,
  };
  const lines = [
    // Two EUR payments received at 1.10 and 1.12: their home values in UF.
    {
      index: 1,
      type: 'payment_received' as const,
      accountId: 2,
      amount: 100,
      homeAmount: 110,
    },
    {
      index: 2,
      type: 'payment_received' as const,
      accountId: 2,
      amount: 100,
      homeAmount: 112,
    },
    // An added line converts at the deposit rate.
    { index: 3, type: 'other' as const, accountId: 4, amount: 50 },
  ];

  it('items at their own home value, lines and cash back at the deposit rate; balances in home', () => {
    const entries = buildBankDepositEntries(deposit as any, lines as any, {});
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    const net = (id: number) =>
      entries
        .filter((e) => e.accountId === id)
        .reduce((s, e) => s + Math.round((e.debit - e.credit) * 100), 0) / 100;
    expect(net(2)).toBe(-222); // UF: 110 + 112
    expect(net(4)).toBe(-57.5); // 50 x 1.15
    expect(net(9)).toBe(17.25); // cash back 15 x 1.15
    expect(net(1)).toBe(262.25); // 222 + 57.5 - 17.25
    expect(entries.reduce((s, e) => s + e.debit - e.credit, 0)).toBeCloseTo(
      0,
      9,
    );
    expect(entries.every((e) => e.currencyCode === 'EUR')).toBe(true);
  });

  it('a home deposit is unchanged (rate 1, amounts as given)', () => {
    const entries = buildBankDepositEntries(
      {
        ...deposit,
        currencyCode: 'USD',
        exchangeRate: undefined,
        foreign: false,
        total: 135,
        cashBackAmount: 15,
      } as any,
      [
        { index: 1, type: 'payment_received', accountId: 2, amount: 100 },
        { index: 2, type: 'other', accountId: 4, amount: 50 },
      ] as any,
      {},
    );
    expect(
      entries.map((e) => [e.accountId, e.debit, e.credit, e.exchangeRate]),
    ).toEqual([
      [1, 135, 0, 1],
      [9, 15, 0, 1],
      [2, 0, 100, 1],
      [4, 0, 50, 1],
    ]);
  });

  it('depositLineHome: item home value when known, else amount x rate (exact)', () => {
    expect(depositLineHome({ amount: 100, homeAmount: 110 }, '1.15')).toBe(
      11000n,
    );
    expect(depositLineHome({ amount: 33.33 }, '1.234567891')).toBe(4115n);
    expect(depositLineHome({ amount: -10 }, '1.15')).toBe(-1150n);
  });

  it('a EUR deposit at rate 1.000000000 still uses the per-line home amounts', () => {
    const entries = buildBankDepositEntries(
      { ...deposit, exchangeRate: '1.000000000', cashBackAmount: 0 } as any,
      lines as any,
      {},
    );
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    const net = (id: number) =>
      entries
        .filter((e) => e.accountId === id)
        .reduce((s, e) => s + Math.round((e.debit - e.credit) * 100), 0) / 100;
    expect(net(2)).toBe(-222); // items at their own rates (1.10, 1.12)
    expect(net(4)).toBe(-50); // line at the deposit rate 1
    expect(net(1)).toBe(272);
    expect(
      entries.reduce(
        (s, e) => s + Math.round(e.debit * 100) - Math.round(e.credit * 100),
        0,
      ),
    ).toBe(0);
  });
});
