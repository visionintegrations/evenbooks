import { describe, expect, it } from 'vitest';
import { evaluateExpression } from './quickmath';

describe('QuickMath', () => {
  it.each([
    ['108*1.085', 117.18],
    ['4*2', 8],
    ['(10+5)/3', 5],
    ['1,250.50', 1250.5],
    ['-3+10', 7],
    ['2*-3', -6],
    ['$40', 40],
  ])('%s = %s', (expr, value) => expect(evaluateExpression(expr)).toBeCloseTo(value, 10));

  it.each(['', 'abc', '2+', '(1+2', '1/0', 'alert(1)', '2**3'])('rejects %j', (expr) =>
    expect(evaluateExpression(expr)).toBeNull(),
  );
});
