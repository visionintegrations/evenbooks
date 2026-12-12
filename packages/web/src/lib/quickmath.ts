/**
 * QuickMath: amount and rate fields accept arithmetic (`108*1.085`), evaluated on Tab/blur.
 * A tiny recursive-descent parser for + - * / and parentheses. No eval, no identifiers.
 */
export function evaluateExpression(input: string): number | null {
  const src = input.replace(/[,$\s]/g, '');
  if (src === '') return null;
  let pos = 0;

  const peek = () => src[pos];
  const number = (): number | null => {
    const m = /^\d*\.?\d+|^\d+\.?/.exec(src.slice(pos));
    if (!m) return null;
    pos += m[0].length;
    return Number(m[0]);
  };
  const factor = (): number | null => {
    const c = peek();
    if (c === '-') {
      pos++;
      const v = factor();
      return v === null ? null : -v;
    }
    if (c === '+') {
      pos++;
      return factor();
    }
    if (c === '(') {
      pos++;
      const v = expr();
      if (peek() !== ')') return null;
      pos++;
      return v;
    }
    return number();
  };
  const term = (): number | null => {
    let v = factor();
    while (v !== null && (peek() === '*' || peek() === '/')) {
      const op = src[pos++];
      const r = factor();
      if (r === null) return null;
      if (op === '/' && r === 0) return null;
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  function expr(): number | null {
    let v = term();
    while (v !== null && (peek() === '+' || peek() === '-')) {
      const op = src[pos++];
      const r = term();
      if (r === null) return null;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }

  const result = expr();
  if (result === null || pos !== src.length || !Number.isFinite(result)) return null;
  return result;
}
