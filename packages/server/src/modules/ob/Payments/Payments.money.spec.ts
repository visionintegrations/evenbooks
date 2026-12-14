import {
  currencyExponent,
  milliToDecimal,
  milliToMinor,
  minorToMilli,
  toMilli,
} from './Payments.money';

describe('Evenbooks M7a payments money (fixed decimals, no floats)', () => {
  it('parses decimal strings and numbers into integer thousandths', () => {
    expect(toMilli('200')).toBe(200000);
    expect(toMilli('200.5')).toBe(200500);
    expect(toMilli('0.001')).toBe(1);
    expect(toMilli(1234.567)).toBe(1234567);
    expect(toMilli('-12.30')).toBe(-12300);
    expect(toMilli(0)).toBe(0);
  });

  it('rounds half up on the fourth decimal (float artifacts from engine getters)', () => {
    expect(toMilli(0.1 + 0.2)).toBe(300);
    expect(toMilli(299.99999999999994)).toBe(300000);
    expect(toMilli('1.0005')).toBe(1001);
    expect(toMilli('1.0004')).toBe(1000);
  });

  it('rejects values that are not plain decimals', () => {
    expect(() => toMilli('abc')).toThrow();
    expect(() => toMilli('1e5')).toThrow();
    expect(() => toMilli(Number.NaN)).toThrow();
    expect(() => toMilli('')).toThrow();
  });

  it('knows currency exponents (JPY 0, KWD 3, default 2)', () => {
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('jpy')).toBe(0);
    expect(currencyExponent('KWD')).toBe(3);
    expect(currencyExponent('EUR')).toBe(2);
  });

  it('converts thousandths to provider minor units per exponent', () => {
    expect(milliToMinor(200000, 'USD')).toBe(20000);
    expect(milliToMinor(1500000, 'JPY')).toBe(1500);
    expect(milliToMinor(1234, 'KWD')).toBe(1234);
  });

  it('refuses amounts finer than the currency allows', () => {
    expect(() => milliToMinor(10005, 'USD')).toThrow();
    expect(() => milliToMinor(1500500, 'JPY')).toThrow();
  });

  it('converts minor units back to thousandths', () => {
    expect(minorToMilli(20000, 'USD')).toBe(200000);
    expect(minorToMilli(1500, 'JPY')).toBe(1500000);
    expect(minorToMilli(1234, 'KWD')).toBe(1234);
    expect(() => minorToMilli(1.5, 'USD')).toThrow();
  });

  it('formats thousandths as an exact decimal string', () => {
    expect(milliToDecimal(200500)).toBe('200.500');
    expect(milliToDecimal(1)).toBe('0.001');
    expect(milliToDecimal(-12300)).toBe('-12.300');
    expect(milliToDecimal(0)).toBe('0.000');
  });
});
