import {
  linkParentRows,
  parentsFirst,
  resolveParentRow,
  setCreatedId,
  setParentName,
} from './importParentRows';
import { getRowErrors } from './importRowErrors';

const fileOf = (cells: { name: string; code?: string; parent?: string }[]) => {
  const rows = cells.map(({ name, parent }) => {
    const row: Record<string | symbol, any> = { name };
    if (parent) setParentName(row, 'parentId', 'Parent', parent);
    return row;
  });
  linkParentRows(rows, cells, ['name', 'code']);
  return rows;
};
const errorsOf = (row: object) =>
  getRowErrors(row).map((error) => error.errorMessage);

describe('parents in the rows of an import file', () => {
  it('puts every parent before its children and keeps the row indexes', () => {
    const rows = fileOf([
      { name: 'C', parent: ' b ' },
      { name: 'B', parent: '100' },
      { name: 'Other' },
      { name: 'A', code: '100' },
    ]);
    expect(rows.flatMap(errorsOf)).toEqual([]);
    expect(parentsFirst(rows).map(([index]) => index)).toEqual([3, 1, 0, 2]);
  });

  it('gives a child the id of its created parent', () => {
    const [child, parent] = fileOf([{ name: 'B', parent: 'A' }, { name: 'A' }]);
    setCreatedId(parent, { id: 9 });
    resolveParentRow(child);
    expect(child.parentId).toBe(9);
    expect(errorsOf(child)).toEqual([]);
  });

  it('refuses a child whose parent was not created', () => {
    const [child] = fileOf([{ name: 'B', parent: 'A' }, { name: 'A' }]);
    resolveParentRow(child);
    expect(errorsOf(child)).toEqual([
      'Column "Parent": "A" (row 2) was not imported.',
    ]);
  });

  it('refuses unknown and ambiguous parents', () => {
    const rows = fileOf([
      { name: 'A' },
      { name: 'B', code: 'A' },
      { name: 'C', parent: 'A' },
      { name: 'D', parent: 'X' },
    ]);
    expect(rows.map(errorsOf)).toEqual([
      [],
      [],
      ['Column "Parent": "A" matches more than one record.'],
      ['Column "Parent": nothing matches "X".'],
    ]);
  });

  it('refuses a cycle once per row, and keeps all the rows', () => {
    const rows = fileOf([
      { name: 'Below', parent: 'A' },
      { name: 'A', parent: 'B' },
      { name: 'B', parent: 'A' },
      { name: 'Self', parent: 'Self' },
    ]);
    expect(
      parentsFirst(rows)
        .map(([index]) => index)
        .sort(),
    ).toEqual([0, 1, 2, 3]);
    rows.forEach(resolveParentRow);
    expect(rows.map((row) => errorsOf(row).length)).toEqual([1, 1, 1, 1]);
    expect(errorsOf(rows[0])).toEqual([
      'Column "Parent": "A" (row 2) was not imported.',
    ]);
  });
});
