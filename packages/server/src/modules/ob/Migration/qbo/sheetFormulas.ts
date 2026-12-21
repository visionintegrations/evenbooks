import * as XLSX from 'xlsx';

/** References are followed this deep; report totals nest only a few levels. */
const MAX_REF_DEPTH = 64;
const TOKEN =
  /\s*(?:(\d+(?:\.\d*)?|\.\d+)|\$?([A-Z]{1,3})\$?(\d{1,7})|([()+-]))/y;

/**
 * QuickBooks Online writes report amounts to Excel as formulas ("=107.20", "=(B9)+(B10)") with a cached
 * value of 0 that Excel replaces when it opens the file. This fills in the real values of such cells.
 * Only numbers, cell references, + and -, and brackets are understood; any other formula keeps its cached
 * value, and so does every formula whose cached value is already set.
 */
export function fillUncachedFormulas(sheet: XLSX.WorkSheet): void {
  const values = new Map<string, number | null>();
  const pending = new Set<string>();

  const cellValue = (address: string, depth: number): number | null => {
    const known = values.get(address);
    if (known !== undefined) return known;
    const cell: XLSX.CellObject | undefined = sheet[address];
    if (!cell) return 0;
    // An error cell (#DIV/0!) holds its error code as a number: never an amount.
    if (cell.t === 'e') return null;
    if (!isUncached(cell)) {
      if (cell.v === undefined || cell.v === '') return 0;
      return typeof cell.v === 'number' ? cell.v : null;
    }
    // A circular reference has no value.
    if (depth > MAX_REF_DEPTH || pending.has(address)) return null;
    pending.add(address);
    const value = evaluate(String(cell.f), (ref) => cellValue(ref, depth + 1));
    pending.delete(address);
    values.set(address, value);
    return value;
  };

  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!') || !isUncached(sheet[address])) continue;
    const value = cellValue(address, 0);
    if (value === null) continue;
    sheet[address].t = 'n';
    sheet[address].v = value;
    delete sheet[address].w;
  }
}

const isUncached = (cell: XLSX.CellObject) =>
  !!cell.f &&
  cell.t !== 'e' &&
  (cell.v === undefined || cell.v === '' || cell.v === 0);

/** Sum of signed terms, without recursion on brackets; null when the text is anything else. */
function evaluate(
  formula: string,
  valueOf: (address: string) => number | null,
): number | null {
  const signs: number[] = [];
  let outer = 1;
  let sign = 1;
  let total = 0;
  let wantTerm = true;
  let at = 0;
  const text = formula.trimEnd();
  while (at < text.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m) return null;
    at = TOKEN.lastIndex;
    const [, number, column, row, symbol] = m;
    if (symbol === '+' || symbol === '-') {
      const s = symbol === '-' ? -1 : 1;
      sign = wantTerm ? sign * s : s;
      wantTerm = true;
    } else if (symbol === '(') {
      if (!wantTerm) return null;
      signs.push(outer);
      outer *= sign;
      sign = 1;
    } else if (symbol === ')') {
      if (wantTerm || !signs.length) return null;
      outer = signs.pop() as number;
    } else {
      if (!wantTerm) return null;
      const value = number ? Number(number) : valueOf(`${column}${row}`);
      if (value === null) return null;
      total += outer * sign * value;
      sign = 1;
      wantTerm = false;
    }
  }
  if (wantTerm || signs.length) return null;
  // Amounts have at most a few decimals: drop floating-point dust such as 0.1 + 0.2.
  const rounded = Math.round(total * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}
