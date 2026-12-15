import {
  accountItem,
  buildRevaluationEntries,
  creditItem,
  documentItem,
  ledgerImbalance,
  revalueItems,
  reverseRevaluationEntries,
  rowForeignCents,
  totalAdjustment,
  REVALUATION_REVERSAL_TYPE,
  REVALUATION_TYPE,
} from './fx-revaluation';

/**
 * Evenbooks M8-FX R8: revaluation of open foreign balances at a date. Worked
 * example of the design note (slice 1b): EUR at 1.25 on D.
 */
const AR = { accountId: 11, accountNormal: 'debit', currencyCode: 'EUR' };
const AP = { accountId: 12, accountNormal: 'credit', currencyCode: 'EUR' };
const GAIN_LOSS = 99;

const invoice = documentItem('invoice', {
  ...AR,
  id: 1,
  number: 'INV-1',
  contactId: 7,
  total: 200,
  rate: 1.1,
  payments: [50],
});
const bill = documentItem('bill', {
  ...AP,
  id: 2,
  number: 'B-1',
  contactId: 8,
  total: 80,
  rate: 1.1,
});
const bank = accountItem({
  id: 21,
  name: 'EUR bank',
  accountNormal: 'debit',
  currencyCode: 'EUR',
  rows: [{ debit: 57.5, credit: 0, rate: 1.15, currencyCode: 'EUR' }],
});

describe('revaluation items (R8)', () => {
  it('invoice: foreign open and booked home from its own postings', () => {
    expect(invoice.foreignOpen).toBe(15000n);
    expect(invoice.bookedHome).toBe(16500n); // 220.00 - 55.00
  });

  it('bill: negative (credit side)', () => {
    expect(bill.foreignOpen).toBe(-8000n);
    expect(bill.bookedHome).toBe(-8800n);
  });

  it('credits applied at their own rate and write-offs reduce an invoice', () => {
    const item = documentItem('invoice', {
      ...AR,
      id: 3,
      total: 100,
      rate: 1.1,
      payments: [10],
      credits: [{ amount: 20, rate: 1.05 }],
      writtenOff: 5,
    });
    expect(item.foreignOpen).toBe(6500n);
    // 110.00 - 11.00 - 21.00 - 5.50
    expect(item.bookedHome).toBe(7250n);
  });

  it('settled document: the final payment took the remaining home (R3), so nothing is left booked', () => {
    const item = documentItem('invoice', {
      ...AR,
      id: 31,
      total: 100,
      rate: 1.115,
      payments: [33.33, 33.33, 33.34],
    });
    expect(item.foreignOpen).toBe(0n);
    expect(item.bookedHome).toBe(0n); // not the 0.01 of per-payment rounding
  });

  it('settled by a payment and a credit at another rate: the payment relief is the remainder (R14)', () => {
    const item = documentItem('invoice', {
      ...AR,
      id: 32,
      total: 100,
      rate: 1.1,
      payments: [60],
      credits: [{ amount: 40, rate: 1.05 }],
    });
    expect(item.foreignOpen).toBe(0n);
    expect(item.bookedHome).toBe(0n); // 110.00 - 68.00 - 42.00, not 2.00
  });

  it('a final payment dated after D is not counted, the earlier payments keep their plain relief', () => {
    const item = documentItem('invoice', {
      ...AR,
      id: 33,
      total: 100,
      rate: 1.115,
      payments: [33.33, 33.33, { amount: 33.34, counted: false }],
    });
    expect(item.foreignOpen).toBe(3334n);
    expect(item.bookedHome).toBe(3718n); // 111.50 - 37.16 - 37.16
  });

  it('a credit applied after D still made the earlier payment final as posted (R14 re-post)', () => {
    const item = documentItem('invoice', {
      ...AR,
      id: 34,
      total: 100,
      rate: 1.1,
      payments: [60],
      credits: [{ amount: 40, rate: 1.05, counted: false }],
    });
    expect(item.foreignOpen).toBe(4000n);
    expect(item.bookedHome).toBe(4200n); // 110.00 - 68.00
  });

  it('credit note is a credit balance; vendor credit a debit balance', () => {
    const cn = creditItem('credit_note', {
      ...AR,
      id: 4,
      total: 30,
      rate: 1.2,
      applied: [10],
      refunds: [5],
    });
    expect(cn.foreignOpen).toBe(-1500n);
    expect(cn.bookedHome).toBe(-1800n);
    const vc = creditItem('vendor_credit', {
      ...AP,
      id: 5,
      total: 30,
      rate: 1.2,
    });
    expect(vc.foreignOpen).toBe(3000n);
    expect(vc.bookedHome).toBe(3600n);
  });

  it('bank account: foreign amount of each row = home / row rate, exact', () => {
    expect(bank.foreignOpen).toBe(5000n);
    expect(bank.bookedHome).toBe(5750n);
    expect(rowForeignCents({ debit: 0, credit: 110, rate: 1.1 })).toBe(-10000n);
  });

  const mxnBank = (rows: any[]) =>
    accountItem({ id: 7, accountNormal: 'debit', currencyCode: 'MXN', rows });

  it('bank account below rate 1: the source document amount gives the exact foreign balance', () => {
    // MXN at 0.05: 10.01 and 10.00 both book 0.50 home; home / rate cannot tell them apart.
    const item = mxnBank([
      {
        debit: 0.5,
        credit: 0,
        rate: 0.05,
        currencyCode: 'MXN',
        sourceAmount: '10.01',
      },
      {
        debit: 0,
        credit: 0.5,
        rate: 0.05,
        currencyCode: 'MXN',
        sourceAmount: '10.01',
      },
      {
        debit: 0.5,
        credit: 0,
        rate: 0.05,
        currencyCode: 'MXN',
        sourceAmount: '10.01',
      },
    ]);
    expect(item.notRevalued).toBeFalsy();
    expect(item.foreignOpen).toBe(1001n);
    expect(item.bookedHome).toBe(50n);
  });

  it('bank account below rate 1 without a source amount is not revalued (never a guessed balance)', () => {
    const item = mxnBank([
      { debit: 0.5, credit: 0, rate: 0.05, currencyCode: 'MXN' },
    ]);
    expect(item.notRevalued).toMatch(/exactly/);
    const lines = revalueItems([item], { MXN: '0.06' });
    expect(lines).toHaveLength(0);
  });

  it('a source amount that does not convert to the row is ignored; rate >= 1 derives exactly', () => {
    const item = accountItem({
      id: 8,
      accountNormal: 'debit',
      currencyCode: 'EUR',
      rows: [
        {
          debit: 110,
          credit: 0,
          rate: 1.1,
          currencyCode: 'EUR',
          sourceAmount: '90',
        },
      ],
    });
    expect(item.notRevalued).toBeFalsy();
    expect(item.foreignOpen).toBe(10000n);
  });

  it('a foreign bank deposit row: the exact source amount wins although home != amount x rate', () => {
    // 50 EUR received @1.12, deposited @1.15: the row books 56.00 at 1.15.
    const row = {
      debit: 56,
      credit: 0,
      rate: 1.15,
      currencyCode: 'EUR',
      sourceAmount: '50',
      sourceExact: true,
    };
    const one = accountItem({
      id: 11,
      accountNormal: 'debit',
      currencyCode: 'EUR',
      rows: [row],
    });
    expect(one.notRevalued).toBeFalsy();
    expect(one.foreignOpen).toBe(5000n);
    expect(revalueItems([one], { EUR: '1.20' })[0].revaluedHome).toBe(6000n);
    // Voided: the reversal mirrors it, so nothing is left in either view.
    const voided = accountItem({
      id: 11,
      accountNormal: 'debit',
      currencyCode: 'EUR',
      rows: [row, { ...row, debit: 0, credit: 56 }],
    });
    expect(voided.notRevalued).toBeFalsy();
    expect(voided.foreignOpen).toBe(0n);
    expect(voided.bookedHome).toBe(0n);
  });

  it('a row in another currency (e.g. home at rate 1) makes the account not revalued', () => {
    const item = accountItem({
      id: 9,
      accountNormal: 'debit',
      currencyCode: 'EUR',
      rows: [
        { debit: 110, credit: 0, rate: 1.1, currencyCode: 'EUR' },
        { debit: 20, credit: 0, rate: 1, currencyCode: 'USD' },
      ],
    });
    expect(item.notRevalued).toMatch(/USD/);
    expect(revalueItems([item], { EUR: '1.2' })).toHaveLength(0);
  });

  it('booked home is summed in thousandths; a balance with fractions of a cent is not revalued', () => {
    const item = accountItem({
      id: 10,
      accountNormal: 'debit',
      currencyCode: 'EUR',
      rows: [{ debit: 1.105, credit: 0, rate: 1.105, currencyCode: 'EUR' }],
    });
    expect(item.notRevalued).toBeTruthy();
  });
});

describe('revalueItems and the journal (R8)', () => {
  const lines = revalueItems([invoice, bill, bank], { EUR: '1.25' });

  it('target = round(foreign open x rate_D), adjustment = target - booked', () => {
    expect(lines.map((l) => [l.revaluedHome, l.adjustment])).toEqual([
      [18750n, 2250n],
      [-10000n, -1200n],
      [6250n, 500n],
    ]);
    expect(totalAdjustment(lines)).toBe(1550n);
  });

  it('a currency without a rate is refused, never treated as 1', () => {
    expect(() => revalueItems([invoice], {})).toThrow(
      /REVALUATION_RATE_MISSING/,
    );
  });

  it('skips items with nothing open and nothing booked', () => {
    const settled = documentItem('invoice', {
      ...AR,
      id: 9,
      total: 100,
      rate: 1.1,
      payments: [100],
    });
    expect(revalueItems([settled], { EUR: '1.3' })).toEqual([]);
  });

  const entries = buildRevaluationEntries(lines, {
    runId: 5,
    date: '2026-12-31',
    homeCurrency: 'USD',
    gainLossAccountId: GAIN_LOSS,
    transactionNumber: 'FXR-5',
  });

  it('posts control lines and gain/loss per basis view, home currency at rate 1', () => {
    const view = entries.map((e) => [e.accountId, e.debit, e.credit, e.basis]);
    expect(view).toEqual([
      [11, 22.5, 0, 'accrual'],
      [12, 0, 12, 'accrual'],
      [21, 5, 0, null],
      [GAIN_LOSS, 0, 10.5, 'accrual'],
      [GAIN_LOSS, 0, 5, null],
    ]);
    expect(entries.every((e) => e.exchangeRate === 1)).toBe(true);
    expect(entries.every((e) => e.currencyCode === 'USD')).toBe(true);
    expect(entries.every((e) => e.transactionType === REVALUATION_TYPE)).toBe(
      true,
    );
    expect(entries[0].contactId).toBe(7);
  });

  it('balances exactly in the accrual and cash views (R1)', () => {
    expect(ledgerImbalance(entries)).toEqual({ accrual: 0n, cash: 0n });
  });

  it('reversal at D+1 is the exact swap and nets the journal to zero', () => {
    const reversal = reverseRevaluationEntries(entries, '2027-01-01');
    expect(reversal.every((e) => e.date === '2027-01-01')).toBe(true);
    expect(
      reversal.every((e) => e.transactionType === REVALUATION_REVERSAL_TYPE),
    ).toBe(true);
    expect(ledgerImbalance([...entries, ...reversal])).toEqual({
      accrual: 0n,
      cash: 0n,
    });
    const perAccount = new Map<string, number>();
    for (const e of [...entries, ...reversal]) {
      const k = `${e.accountId}:${e.basis}`;
      perAccount.set(
        k,
        Math.round(((perAccount.get(k) ?? 0) + e.debit - e.credit) * 100) / 100,
      );
    }
    expect([...perAccount.values()].every((v) => v === 0)).toBe(true);
  });

  it('nothing to post when every adjustment is zero', () => {
    const flat = revalueItems([invoice], { EUR: '1.1' });
    expect(
      buildRevaluationEntries(flat, {
        runId: 1,
        date: '2026-12-31',
        homeCurrency: 'USD',
        gainLossAccountId: GAIN_LOSS,
      }),
    ).toEqual([]);
  });
});
