import { BankTransaction } from '@/modules/BankingTransactions/models/BankTransaction';
import { BankTransactionGL } from '@/modules/BankingTransactions/commands/BankTransactionGL';
import { normalizeLedgerEntries } from '@/modules/ob/Fx/LedgerBalanceGuard';
import {
  planTransferPosting,
  transferForeignCurrency,
  transferRate,
} from './Transfers.fx';

/**
 * Evenbooks M8-FX R9: a transfer between a foreign and a home account posts
 * the same home amount on both sides: foreign x rate, or the home amount the
 * user entered (rate derived). The entry balances in home.
 */
const usd = (id: number) => ({
  id,
  active: true,
  accountType: 'bank',
  currencyCode: 'USD',
});
const eur = (id: number) => ({ ...usd(id), currencyCode: 'EUR' });
const gbp = (id: number) => ({ ...usd(id), currencyCode: 'GBP' });

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

/** Runs the upstream cashflow GL builder plus the ledger guard on a plan. */
const post = (plan: ReturnType<typeof planTransferPosting>) => {
  const txn = Object.assign(new BankTransaction(), {
    id: 7,
    date: '2026-12-10',
    transactionType: plan.transactionType,
    cashflowAccountId: plan.cashflowAccountId,
    creditAccountId: plan.creditAccountId,
    amount: plan.amount,
    exchangeRate: plan.exchangeRate,
    currencyCode: plan.currencyCode,
    cashflowAccount: { accountNormal: 'debit' },
    creditAccount: { accountNormal: 'debit' },
  });
  const entries = new BankTransactionGL(txn as any).getCashflowLedger()
    .entries as any[];
  normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
  const net = (accountId: number) =>
    entries
      .filter((e) => e.accountId === accountId)
      .reduce((s, e) => s + Math.round((e.debit - e.credit) * 100), 0) / 100;
  return { entries, net };
};

describe('M8-FX R9 transfer currency', () => {
  it('home -> home is a home transfer (rate 1, unchanged)', () => {
    expect(transferForeignCurrency(usd(1), usd(2), 'USD')).toBeNull();
  });

  it('foreign <-> home and foreign -> same foreign use that currency', () => {
    expect(transferForeignCurrency(eur(1), usd(2), 'USD')).toBe('EUR');
    expect(transferForeignCurrency(usd(1), eur(2), 'USD')).toBe('EUR');
    expect(transferForeignCurrency(eur(1), eur(2), 'USD')).toBe('EUR');
  });

  it('two different foreign currencies: FOREIGN_CURRENCY_NOT_SUPPORTED', () => {
    expect(codeOf(() => transferForeignCurrency(eur(1), gbp(2), 'USD'))).toBe(
      'FOREIGN_CURRENCY_NOT_SUPPORTED',
    );
  });
});

describe('M8-FX R9 transfer rate', () => {
  it('no rate and no home amount: null (the resolver decides)', () => {
    expect(transferRate({ amount: 1000 })).toBeNull();
  });

  it('a given rate is validated and normalised', () => {
    expect(transferRate({ amount: 1000, exchangeRate: '1.1' })).toBe(
      '1.100000000',
    );
    expect(codeOf(() => transferRate({ amount: 1000, exchangeRate: 0 }))).toBe(
      'INVALID_EXCHANGE_RATE',
    );
    expect(
      codeOf(() => transferRate({ amount: 1, exchangeRate: '1.1234567891' })),
    ).toBe('INVALID_EXCHANGE_RATE');
  });

  it('an entered home amount derives the rate (9 dp)', () => {
    expect(transferRate({ amount: 1000, homeAmount: 1105 })).toBe(
      '1.105000000',
    );
    expect(transferRate({ amount: 3, homeAmount: 10 })).toBe('3.333333333');
  });

  it('a home amount the derived rate cannot reproduce is refused', () => {
    // 10^8 x any 9-dp rate moves in steps of 0.1: 123,456,789.01 is not reachable.
    expect(
      codeOf(() =>
        transferRate({ amount: 100000000, homeAmount: '123456789.01' }),
      ),
    ).toBe('INVALID_EXCHANGE_RATE');
  });

  it('rate and home amount together must agree', () => {
    expect(
      transferRate({ amount: 1000, exchangeRate: '1.105', homeAmount: 1105 }),
    ).toBe('1.105000000');
    expect(
      codeOf(() =>
        transferRate({ amount: 1000, exchangeRate: '1.1', homeAmount: 1105 }),
      ),
    ).toBe('INVALID_EXCHANGE_RATE');
  });
});

describe('M8-FX R9 transfer posting', () => {
  it('1,000 EUR @1.10 from the EUR bank to the USD bank: both sides move 1,100.00', () => {
    const plan = planTransferPosting({
      from: eur(1),
      to: usd(2),
      amount: 1000,
      currencyCode: 'EUR',
      rate: '1.100000000',
    });
    expect(plan).toMatchObject({
      transactionType: 'transfer_to_account',
      cashflowAccountId: 1,
      creditAccountId: 2,
      currencyCode: 'EUR',
      homeAmount: 1100,
    });
    const { entries, net } = post(plan);
    expect(net(1)).toBe(-1100);
    expect(net(2)).toBe(1100);
    expect(entries.reduce((s, e) => s + e.debit - e.credit, 0)).toBe(0);
  });

  it('entered home amount 1,105.00: rate derived, both sides move 1,105.00', () => {
    const rate = transferRate({ amount: 1000, homeAmount: 1105 })!;
    const { net } = post(
      planTransferPosting({
        from: eur(1),
        to: usd(2),
        amount: 1000,
        currencyCode: 'EUR',
        rate,
      }),
    );
    expect(net(1)).toBe(-1105);
    expect(net(2)).toBe(1105);
  });

  it('home -> foreign posts on the foreign account (money in), same home amount', () => {
    const plan = planTransferPosting({
      from: usd(2),
      to: eur(1),
      amount: 500,
      currencyCode: 'EUR',
      rate: '1.234567891',
    });
    expect(plan).toMatchObject({
      transactionType: 'transfer_from_account',
      cashflowAccountId: 1,
      creditAccountId: 2,
      currencyCode: 'EUR',
      homeAmount: 617.28,
    });
    const { net } = post(plan);
    expect(net(1)).toBe(617.28);
    expect(net(2)).toBe(-617.28);
  });

  it('foreign -> same foreign: one rate for both sides', () => {
    const { net } = post(
      planTransferPosting({
        from: eur(1),
        to: eur(3),
        amount: 250.5,
        currencyCode: 'EUR',
        rate: '1.08',
      }),
    );
    expect(net(1)).toBe(-270.54);
    expect(net(3)).toBe(270.54);
  });

  it('home -> home keeps the existing posting at rate 1', () => {
    expect(
      planTransferPosting({
        from: usd(1),
        to: usd(2),
        amount: 75,
        currencyCode: null,
        rate: null,
      }),
    ).toMatchObject({
      transactionType: 'transfer_to_account',
      cashflowAccountId: 1,
      creditAccountId: 2,
      exchangeRate: 1,
      homeAmount: 75,
    });
  });
});
