import { ownAmountRowClassName, withCollapsedTotals } from '../parentRows';

const row = (cells: string[], rowTypes: string[], children?: any[]) => ({
  cells: cells.map((value) => ({ value })),
  rowTypes,
  children,
});
const parent = row(
  ['Utilities', '100.00'],
  ['ACCOUNT'],
  [
    row(['Power', '500.00'], ['ACCOUNT']),
    row(['Total Utilities', '600.00'], ['TOTAL']),
  ],
);
const accessor = (i: number) => (original: any) => original.cells[i].value;

const columns = withCollapsedTotals([
  { key: 'name', accessor: 'cells[0].value' },
  { key: 'group', columns: [{ key: 'total', accessor: 'cells[1].value' }] },
]) as any[];
const Cell = columns[1].columns[0].Cell;
const render = (isExpanded: boolean, original: any = parent) =>
  Cell({
    row: { canExpand: !!original.children, isExpanded, original },
    column: { accessor: accessor(1) },
    value: original.cells[1].value,
  });

describe('parent account rows on a statement', () => {
  it('show the total including sub-accounts while collapsed', () => {
    expect(render(false).props.children).toBe('600.00');
  });

  it('show their own amount while expanded', () => {
    expect(render(true).props.children).toBe('100.00');
  });

  it('leave a row without sub-accounts and the name column alone', () => {
    expect(render(false, parent.children![0]).props.children).toBe('500.00');
    expect(columns[0].Cell).toBeUndefined();
  });

  it('mark account parents so their expanded amount stays visible', () => {
    expect(ownAmountRowClassName(parent)).toBe('row--own-amount');
    expect(
      ownAmountRowClassName({ ...parent, rowTypes: ['ACCOUNTS'] }),
    ).toBeUndefined();
    expect(ownAmountRowClassName(parent.children![0])).toBeUndefined();
  });
});
