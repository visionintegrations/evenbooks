import {
  CREDIT_CARD_CREDIT_REFERENCE,
  CreditCardCreditError,
  buildCreditCardCreditEntries,
  computeCreditTotal,
  isFixedAmount,
} from './CreditCardCredits.utils';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M8 P2 card credit amounts', () => {
  it('accepts amounts with at most two decimals', () => {
    expect(isFixedAmount(80)).toBe(true);
    expect(isFixedAmount('50.25')).toBe(true);
    expect(isFixedAmount(0.1)).toBe(true);
    expect(isFixedAmount(50.255)).toBe(false);
    expect(isFixedAmount('abc')).toBe(false);
    expect(isFixedAmount(Infinity)).toBe(false);
    expect(isFixedAmount(null)).toBe(false);
  });

  it('total = sum of lines in integer cents (no float drift)', () => {
    expect(
      computeCreditTotal([{ amount: 0.1 }, { amount: 0.2 }, { amount: 50 }]),
    ).toBe(50.3);
  });

  it('a negative line lowers the total', () => {
    expect(computeCreditTotal([{ amount: 100 }, { amount: -20 }])).toBe(80);
  });

  it('refuses an empty credit, a zero line, a sub-cent line and a total <= 0', () => {
    expect(codeOf(() => computeCreditTotal([]))).toBe(
      CreditCardCreditError.CARD_CREDIT_EMPTY,
    );
    expect(
      codeOf(() => computeCreditTotal([{ amount: 10 }, { amount: 0 }])),
    ).toBe(CreditCardCreditError.CARD_CREDIT_LINE_AMOUNT_INVALID);
    expect(codeOf(() => computeCreditTotal([{ amount: 10.001 }]))).toBe(
      CreditCardCreditError.CARD_CREDIT_LINE_AMOUNT_INVALID,
    );
    expect(
      codeOf(() => computeCreditTotal([{ amount: 10 }, { amount: -10 }])),
    ).toBe(CreditCardCreditError.CARD_CREDIT_TOTAL_NOT_POSITIVE);
    expect(codeOf(() => computeCreditTotal([{ amount: -5 }]))).toBe(
      CreditCardCreditError.CARD_CREDIT_TOTAL_NOT_POSITIVE,
    );
  });
});

describe('M8 P2 card credit journal', () => {
  const credit = {
    id: 9,
    cardAccountId: 30,
    payeeId: 4,
    creditDate: '2026-12-10',
    referenceNo: 'CC-1',
    currencyCode: 'USD',
    total: 80,
    userId: 2,
    branchId: null,
  };
  const normals = { 30: 'credit', 40: 'debit', 41: 'debit' };

  it('debits the card for the total and credits each line, on the payee', () => {
    const entries = buildCreditCardCreditEntries(
      credit,
      [
        { index: 1, accountId: 40, amount: 50, description: 'Returned tent' },
        { index: 2, accountId: 41, amount: 30 },
      ],
      normals,
    );
    expect(
      entries.map((e) => [e.accountId, e.debit, e.credit, e.contactId]),
    ).toEqual([
      [30, 80, 0, 4],
      [40, 0, 50, 4],
      [41, 0, 30, 4],
    ]);
    expect(entries.every((e) => e.transactionType === 'CreditCardCredit')).toBe(
      true,
    );
    expect(CREDIT_CARD_CREDIT_REFERENCE).toBe('CreditCardCredit');
    expect(entries.every((e) => e.transactionId === 9)).toBe(true);
    expect(entries[0].accountNormal).toBe('credit');
    expect(entries[1].note).toBe('Returned tent');
  });

  it('a negative line posts as a debit', () => {
    const entries = buildCreditCardCreditEntries(
      { ...credit, total: 80 },
      [
        { index: 1, accountId: 40, amount: 100 },
        { index: 2, accountId: 41, amount: -20 },
      ],
      normals,
    );
    expect(entries.map((e) => [e.accountId, e.debit, e.credit])).toEqual([
      [30, 80, 0],
      [40, 0, 100],
      [41, 20, 0],
    ]);
  });

  it('refuses a journal that does not balance', () => {
    expect(
      codeOf(() =>
        buildCreditCardCreditEntries(
          { ...credit, total: 81 },
          [{ index: 1, accountId: 40, amount: 80 }],
          normals,
        ),
      ),
    ).toBe(CreditCardCreditError.CARD_CREDIT_LEDGER_UNBALANCED);
  });

  it('no payee leaves the rows without a contact', () => {
    const entries = buildCreditCardCreditEntries(
      { ...credit, payeeId: null, total: 10 },
      [{ index: 1, accountId: 40, amount: 10 }],
      normals,
    );
    expect(entries.map((e) => e.contactId)).toEqual([undefined, undefined]);
  });
});
