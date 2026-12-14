import {
  centsToString,
  engineToCents,
  milliToCents,
  parseMoneyToCentsBig,
} from './money';

describe('M3 money', () => {
  it('parses export amounts to bigint cents without float math', () => {
    expect(parseMoneyToCentsBig('$1,234.56')).toBe(123456n);
    expect(parseMoneyToCentsBig('-1,234.56')).toBe(-123456n);
    expect(parseMoneyToCentsBig('(1,234.56)')).toBe(-123456n);
    expect(parseMoneyToCentsBig('1,234.56-')).toBe(-123456n);
    expect(parseMoneyToCentsBig('-$25.00')).toBe(-2500n);
    expect(parseMoneyToCentsBig('$-25.00')).toBe(-2500n);
    expect(parseMoneyToCentsBig('\u00a01 234.5 ')).toBe(123450n);
    expect(parseMoneyToCentsBig('')).toBe(0n);
    expect(parseMoneyToCentsBig('0.00')).toBe(0n);
    expect(parseMoneyToCentsBig('.5')).toBe(50n);
    expect(parseMoneyToCentsBig('90071992547409.93')).toBe(9007199254740993n);
  });

  it('rejects more than two decimals, text and formulas', () => {
    expect(parseMoneyToCentsBig('1.234')).toBeNull();
    expect(parseMoneyToCentsBig('abc')).toBeNull();
    expect(parseMoneyToCentsBig('=SUM(A1:A2)')).toBeNull();
    expect(parseMoneyToCentsBig('1,23.00')).toBeNull();
    expect(parseMoneyToCentsBig('-')).toBeNull();
  });

  it('reads numeric (xlsx) cells through their shortest text form', () => {
    expect(parseMoneyToCentsBig(1234.56)).toBe(123456n);
    expect(parseMoneyToCentsBig(-0.1)).toBe(-10n);
    expect(parseMoneyToCentsBig(0.1 + 0.2)).toBeNull();
  });

  it('rounds engine amounts half to even once and flags sub-cent residue', () => {
    expect(engineToCents(12.345)).toEqual({ cents: 1234n, subCent: true });
    expect(engineToCents(12.355)).toEqual({ cents: 1236n, subCent: true });
    expect(engineToCents(-12.345)).toEqual({ cents: -1234n, subCent: true });
    expect(engineToCents(0.1 + 0.2)).toEqual({ cents: 30n, subCent: false });
    expect(engineToCents('100.5')).toEqual({ cents: 10050n, subCent: false });
    expect(milliToCents(-5n)).toEqual({ cents: 0n, subCent: true });
  });

  it('formats cents as decimal strings', () => {
    expect(centsToString(123456n)).toBe('1234.56');
    expect(centsToString(-5n)).toBe('-0.05');
    expect(centsToString(0n)).toBe('0.00');
  });
});
