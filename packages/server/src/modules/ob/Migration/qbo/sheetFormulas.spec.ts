import * as XLSX from 'xlsx';
import { readSheetMatrix } from './QboSheet';
import { fillUncachedFormulas } from './sheetFormulas';

const f = (formula: string, v: number | undefined = 0): XLSX.CellObject => ({
  t: 'n',
  f: formula,
  v,
});
const run = (cells: Record<string, XLSX.CellObject>) => {
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:C9', ...cells };
  fillUncachedFormulas(sheet);
  return (address: string) => sheet[address].v;
};

describe('fillUncachedFormulas', () => {
  it('reads constants, negatives and nested totals as QuickBooks writes them', () => {
    const v = run({
      B1: f('107.20'),
      B2: f('-120.00'),
      B4: f('((B1)+(B2))+(B3)'),
      B5: f('(0)-(B4)'),
      B6: f('(B1)-((B2)-(B5))'),
    });
    expect([v('B1'), v('B2'), v('B4'), v('B5')]).toEqual([
      107.2, -120, -12.8, 12.8,
    ]);
    expect(v('B6')).toBe(240);
  });

  it('adds cents without floating-point dust', () => {
    expect(run({ B1: f('0.1'), B2: f('0.2'), B3: f('B1+B2') })('B3')).toBe(0.3);
  });

  it('keeps a cached value and any formula it does not understand', () => {
    const v = run({
      B1: f('B2', 5),
      B2: f('SUM(B1:B1)'),
      B3: f('2*3'),
      B4: f('B2+1'),
      B5: f('(1)(2)'),
      B6: f('1+'),
      B7: f('(1'),
    });
    expect(v('B1')).toBe(5);
    // B4 refers to a formula that was not understood, so it is not guessed either.
    for (const a of ['B2', 'B3', 'B4', 'B5', 'B6', 'B7']) expect(v(a)).toBe(0);
  });

  it('does not loop or overflow on circular or very long chains', () => {
    const cells: Record<string, XLSX.CellObject> = {
      A1: f('A2'),
      A2: f('A1'),
      C1: f(`${'('.repeat(20000)}7${')'.repeat(20000)}`),
    };
    for (let i = 1; i < 5000; i++) cells[`B${i}`] = f(`B${i + 1}`);
    const v = run(cells);
    expect(v('A1')).toBe(0);
    expect(v('C1')).toBe(7);
  });

  it('is applied when an Excel export is read', () => {
    const sheet: XLSX.WorkSheet = {
      '!ref': 'A1:B2',
      A1: { t: 's', v: 'Checking' },
      B1: f('45.10'),
      A2: { t: 's', v: 'TOTAL' },
      B2: f('(B1)'),
    };
    const file = XLSX.write(
      { SheetNames: ['S'], Sheets: { S: sheet } },
      { type: 'buffer', bookType: 'xlsx' },
    );
    expect(readSheetMatrix(file)).toEqual([
      ['Checking', 45.1],
      ['TOTAL', 45.1],
    ]);
  });
});
