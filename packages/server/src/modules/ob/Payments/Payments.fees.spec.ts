import { decideFee } from './Payments.fees';

const base = {
  depositIsUndepositedFunds: false,
  feeMinor: 320,
  feeCurrency: 'USD',
  intentCurrency: 'USD',
  receivedMilli: 100000,
};

describe('Evenbooks M7d (D2, D4): whether a processing fee posts', () => {
  it('posts the fee when the deposit account is a clearing or bank account', () => {
    expect(decideFee(base)).toEqual({ post: true, milli: 3200 });
    expect(decideFee({ ...base, feeCurrency: 'usd' })).toEqual({
      post: true,
      milli: 3200,
    });
  });

  it('leaves the fee to the bank deposit when the payment sits in Undeposited Funds', () => {
    expect(decideFee({ ...base, depositIsUndepositedFunds: true })).toEqual({
      post: false,
      status: 'on_deposit',
    });
  });

  it('posts nothing when the fee is missing, negative or not an integer', () => {
    for (const feeMinor of [null, undefined, -1, 1.5, Number.NaN]) {
      expect(decideFee({ ...base, feeMinor: feeMinor as any })).toEqual({
        post: false,
        status: 'unknown',
      });
    }
  });

  it('posts nothing for a fee larger than the amount received or in another currency', () => {
    expect(decideFee({ ...base, feeMinor: 10001 })).toEqual({
      post: false,
      status: 'unknown',
    });
    expect(decideFee({ ...base, feeCurrency: 'EUR' })).toEqual({
      post: false,
      status: 'unknown',
    });
  });

  it('records a zero fee without a document', () => {
    expect(decideFee({ ...base, feeMinor: 0 })).toEqual({
      post: false,
      status: 'zero',
    });
  });

  it('converts JPY whole units exactly', () => {
    expect(
      decideFee({
        ...base,
        feeMinor: 36,
        feeCurrency: 'JPY',
        intentCurrency: 'JPY',
        receivedMilli: 1000000,
      }),
    ).toEqual({ post: true, milli: 36000 });
  });
});
