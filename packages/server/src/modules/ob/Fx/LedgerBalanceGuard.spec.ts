import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import {
  LEDGER_ROUNDING_UNPLACEABLE,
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

describe('Home-currency tolerance (R1)', () => {
  it('a rate-1 invoice with 4 lines of 25.0005 commits (3-decimal storage drift)', () => {
    const entries = foreignInvoice([25.0005, 25.0005, 25.0005, 25.0005], 1);
    expect(() => normalizeLedgerEntries(entries)).not.toThrow();
    // Home-currency entries are not rounded.
    expect(entries[1].credit).toBe(25.0005);
  });

  it('still refuses a home-currency gap larger than one milli per entry', () => {
    const entries = [
      entry({ accountId: 10, debit: 100.004 }),
      entry({ accountId: 20, credit: 100 }),
    ];
    expect(() => normalizeLedgerEntries(entries)).toThrow(
      expect.objectContaining({ errorType: LEDGER_UNBALANCED }),
    );
  });

  it('a foreign transaction must balance exactly after rounding', () => {
    const entries = [
      entry({ accountId: 10, debit: 110, exchangeRate: 1.1 }),
      entry({ accountId: 20, credit: 109.99, exchangeRate: 1.1 }),
    ];
    expect(() => normalizeLedgerEntries(entries)).toThrow(
      expect.objectContaining({ errorType: LEDGER_UNBALANCED }),
    );
  });
});

describe('Fx rounding scale and residual placement (R2)', () => {
  it('a KWD home currency keeps 3 decimals', () => {
    const entries = foreignInvoice([33.33, 33.33, 33.33], 0.30001);
    normalizeLedgerEntries(entries, { homeCurrency: 'KWD' });
    const milli = (v: number) => Math.round(v * 1000);
    expect(milli(entries[0].debit)).toBe(29998); // round(99.99 x 0.30001, 3)
    const lines = entries.slice(1).reduce((s, e) => s + milli(e.credit), 0);
    expect(lines).toBe(29998);
  });

  it('other home currencies round to cents', () => {
    const entries = foreignInvoice([33.33, 33.33, 33.33], 0.30001);
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    expect(entries[0].debit).toBe(30);
    expect(net(entries)).toBe(0n);
  });

  it('puts the residual on the largest line that can take it', () => {
    const entries = [
      entry({ accountId: 10, debit: 10, exchangeRate: 2 }),
      entry({ accountId: 20, credit: 9.985, exchangeRate: 2, index: 2 }),
      entry({ accountId: 30, credit: 0.005, exchangeRate: 2, index: 3 }),
      entry({ accountId: 40, credit: 0.005, exchangeRate: 2, index: 4 }),
      entry({ accountId: 50, credit: 0.005, exchangeRate: 2, index: 5 }),
    ];
    // Rounded: 9.99 + 0.01 x 3 = 10.02 credits vs 10.00 debit.
    normalizeLedgerEntries(entries);
    expect(net(entries)).toBe(0n);
    expect(entries[1].credit).toBe(9.97);
  });

  it('never pushes a line to or past zero: skips lines too small to take the residual', () => {
    const entries = [
      entry({ accountId: 10, credit: 0.03, exchangeRate: 2 }),
      entry({ accountId: 20, debit: 0.015, exchangeRate: 2, index: 2 }),
      entry({ accountId: 30, debit: 0.015, exchangeRate: 2, index: 3 }),
      entry({ accountId: 40, debit: 0.015, exchangeRate: 2, index: 4 }),
      entry({ accountId: 50, credit: 0.005, exchangeRate: 2, index: 5 }),
    ];
    // Rounded: debits 0.02 x 3 = 0.06; credits 0.03 + 0.01. A debit line
    // would have to drop to 0, so the credit line grows to 0.03.
    normalizeLedgerEntries(entries);
    expect(net(entries)).toBe(0n);
    expect(entries.slice(1, 4).map((e) => e.debit)).toEqual([0.02, 0.02, 0.02]);
    expect(entries[4].credit).toBe(0.03);
  });

  it('throws a clear error when no line can take the residual', () => {
    const entries = [
      entry({ accountId: 10, credit: 0.04, exchangeRate: 2 }),
      entry({ accountId: 20, debit: 0.015, exchangeRate: 2, index: 2 }),
      entry({ accountId: 30, debit: 0.015, exchangeRate: 2, index: 3 }),
      entry({ accountId: 40, debit: 0.015, exchangeRate: 2, index: 4 }),
    ];
    // Rounded debits 0.02 x 3 = 0.06 vs 0.04 credit: residual 2 cents, but
    // each debit line holds only 2 cents and may not reach zero.
    expect(() => normalizeLedgerEntries(entries)).toThrow(
      expect.objectContaining({ errorType: LEDGER_ROUNDING_UNPLACEABLE }),
    );
  });
});
