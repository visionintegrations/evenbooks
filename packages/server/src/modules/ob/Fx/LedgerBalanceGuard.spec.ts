import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import {
  LEDGER_UNBALANCED,
  normalizeLedgerEntries,
} from './LedgerBalanceGuard';
import { homeCents, toCents } from './fx-money';

const entry = (over: Partial<ILedgerEntry>): ILedgerEntry =>
  ({
    debit: 0,
    credit: 0,
    currencyCode: 'EUR',
    exchangeRate: 1,
    accountNormal: 'debit',
    date: '2026-01-10',
    transactionType: 'SaleInvoice',
    transactionId: 1,
    index: 1,
    ...over,
  }) as ILedgerEntry;

/** A foreign invoice: A/R debit = total x rate, one income credit per line (float products, as upstream builds them). */
const foreignInvoice = (lines: number[], rate: number): ILedgerEntry[] => {
  const total = lines.reduce((s, l) => s + l, 0);
  return [
    entry({
      accountId: 10,
      contactId: 5,
      debit: total * rate,
      exchangeRate: rate,
      basis: AccountingBasis.Accrual,
    }),
    ...lines.map((l, i) =>
      entry({
        accountId: 500 + i,
        credit: l * rate,
        exchangeRate: rate,
        index: i + 2,
        basis: AccountingBasis.Accrual,
      }),
    ),
  ];
};

const net = (entries: ILedgerEntry[]) =>
  entries.reduce((s, e) => s + toCents(e.debit) - toCents(e.credit), 0n);

describe('LedgerBalanceGuard (R1)', () => {
  it('a foreign invoice with 3 lines at 1.234567891 is posted balanced, in cents', () => {
    const entries = foreignInvoice([10.01, 20.02, 30.03], 1.234567891);
    normalizeLedgerEntries(entries);
    expect(net(entries)).toBe(0n);
    for (const e of entries) {
      expect(e.debit).toBe(Math.round(e.debit * 100) / 100);
      expect(e.credit).toBe(Math.round(e.credit * 100) / 100);
    }
    expect(toCents(entries[0].debit)).toBe(homeCents('60.06', '1.234567891'));
  });

  it('throws LEDGER_UNBALANCED on a 0.02 gap', () => {
    const entries = [
      entry({ accountId: 10, debit: 100, exchangeRate: 1 }),
      entry({ accountId: 20, credit: 99.98, exchangeRate: 1 }),
    ];
    expect(() => normalizeLedgerEntries(entries)).toThrow(
      expect.objectContaining({ errorType: LEDGER_UNBALANCED }),
    );
  });

  it('checks the cash view and the accrual view separately', () => {
    const entries = [
      entry({ accountId: 10, debit: 50, basis: AccountingBasis.Accrual }),
      entry({ accountId: 20, credit: 50, basis: AccountingBasis.Accrual }),
      entry({ accountId: 10, debit: 50, basis: AccountingBasis.Cash }),
      entry({ accountId: 30, credit: 49, basis: AccountingBasis.Cash }),
    ];
    expect(() => normalizeLedgerEntries(entries)).toThrow(
      expect.objectContaining({ errorType: LEDGER_UNBALANCED }),
    );
  });

  it('leaves balanced home-currency entries untouched (3 decimals kept)', () => {
    const entries = [
      entry({ accountId: 10, debit: 10.333, currencyCode: 'USD' }),
      entry({ accountId: 20, credit: 10.333, currencyCode: 'USD' }),
    ];
    normalizeLedgerEntries(entries);
    expect(entries[0].debit).toBe(10.333);
  });

  it('checks each transaction of a multi-transaction ledger on its own', () => {
    const entries = [
      entry({ transactionId: 1, accountId: 10, debit: 5 }),
      entry({ transactionId: 2, accountId: 20, credit: 5 }),
    ];
    expect(() => normalizeLedgerEntries(entries)).toThrow(
      expect.objectContaining({ errorType: LEDGER_UNBALANCED }),
    );
  });
});

describe('Fx rounding (R2)', () => {
  it('3 lines of 33.33 EUR at 1.10001: A/R = round(99.99 x rate), lines sum exactly to it', () => {
    const entries = foreignInvoice([33.33, 33.33, 33.33], 1.10001);
    normalizeLedgerEntries(entries);
    const ar = toCents(entries[0].debit);
    expect(ar).toBe(homeCents('99.99', '1.10001'));
    expect(ar).toBe(10999n);
    const lines = entries.slice(1).reduce((s, e) => s + toCents(e.credit), 0n);
    expect(lines).toBe(ar);
    // The residual goes to one income line, never to the A/R line.
    expect(
      entries
        .slice(1)
        .map((e) => toCents(e.credit))
        .sort(),
    ).toEqual([3666n, 3666n, 3667n]);
  });
});
