import {
  milliTimesRate,
  milliToCents,
  milliToNumber,
  normalAmount,
  sumMilli,
  toMilli,
} from './money';

describe('C3 report money (BigInt thousandths)', () => {
  it('parses driver decimals exactly', () => {
    expect(toMilli('1935.300')).toBe(1935300n);
    expect(toMilli('-0.005')).toBe(-5n);
    expect(toMilli(45.1)).toBe(45100n);
    expect(toMilli(null)).toBe(0n);
    expect(toMilli('12')).toBe(12000n);
    expect(toMilli('.5')).toBe(500n);
  });

  it('rejects non-decimal text', () => {
    expect(() => toMilli('1e3')).toThrow();
    expect(() => toMilli('abc')).toThrow();
  });

  it('adds without float drift', () => {
    const values = Array.from({ length: 10 }, () => toMilli('0.1'));
    expect(milliToNumber(sumMilli(values))).toBe(1);
    expect(milliToNumber(toMilli('0.1') + toMilli('0.2'))).toBe(0.3);
  });

  it('rounds to cents half away from zero', () => {
    expect(milliToCents(1005n)).toBe(101n);
    expect(milliToCents(-1005n)).toBe(-101n);
    expect(milliToCents(1004n)).toBe(100n);
    expect(milliToNumber(1289470n)).toBe(1289.47);
    expect(milliToNumber(-645830n)).toBe(-645.83);
    expect(Object.is(milliToNumber(-4n), 0)).toBe(true);
  });

  it('signs amounts by the normal balance', () => {
    expect(normalAmount(100n, 30n, 'debit')).toBe(70n);
    expect(normalAmount(100n, 30n, 'credit')).toBe(-70n);
  });

  it('multiplies an amount by an exchange rate without floats', () => {
    // 0.1 * 3 in floats is 0.30000000000000004; 1234.565 * 1.1 = 1358.0215.
    expect(milliTimesRate('0.100', '3')).toBe(300n);
    expect(milliTimesRate('1234.565', '1.1')).toBe(1358022n);
    expect(milliTimesRate('100.000', '0.123456789')).toBe(12346n);
    expect(milliTimesRate('-10.005', '1.5')).toBe(-15008n);
    expect(milliTimesRate('50', null)).toBe(50000n);
    expect(milliTimesRate('50', 0)).toBe(50000n);
    expect(milliTimesRate(19.99, 1)).toBe(19990n);
  });
});
