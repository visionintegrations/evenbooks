import { readSheetWithSpec } from './QboSheet';
import {
  LIST_COLUMNS,
  ListIndex,
  ListResource,
  planListRows,
} from './QboListPlanner';

const index: ListIndex = {
  categories: [{ id: 1, name: 'Supplies', description: 'Paper and ink' }],
  taxRates: [
    { id: 5, code: 'CA', name: 'California', rate: 7.25, description: null },
  ],
};

const plan = (resource: ListResource, lines: string[]) =>
  planListRows(
    resource,
    readSheetWithSpec(LIST_COLUMNS[resource], Buffer.from(lines.join('\n')))
      .rows,
    index,
  );

describe('planListRows (G38 slice 2)', () => {
  it('item categories match by name, edit a changed description and create new ones', () => {
    const rows = plan('item-categories', [
      'Category,Description',
      'supplies,Paper and ink',
      'Supplies 2,',
      'Services:Design,Layout work',
      'SUPPLIES 2,again',
      ',x',
    ]);
    expect(rows.map((r) => [r.action, r.entityId ?? null])).toEqual([
      ['match', 1],
      ['create', null],
      ['create', null],
      [null, null],
      [null, null],
    ]);
    expect(rows[0].dto).toBeUndefined();
    expect(rows[2].dto).toEqual({
      name: 'Services:Design',
      description: 'Layout work',
    });
    expect(rows[3].errors.map((e) => e.code)).toEqual(['DUPLICATE_KEY']);
    expect(rows[4].errors.map((e) => e.code)).toEqual(['NAME_REQUIRED']);
    const edited = plan('item-categories', [
      'Category,Description',
      'Supplies,Ink only',
    ]);
    expect(edited[0]).toMatchObject({ action: 'update', entityId: 1 });
  });

  it('tax rates match by code or name, never change an existing rate, and read exact percentages', () => {
    const rows = plan('tax-rates', [
      'Tax rate name,Code,Rate,Description',
      'California,CA,7.25%,',
      'Cal state,CA,7.5,',
      'Nevada,,8.875,Clark county',
      'Bad,BAD,101,',
      'Tiny,TINY,0.00001,',
    ]);
    expect(rows.map((r) => [r.action, r.errors.map((e) => e.code)])).toEqual([
      ['match', []],
      [null, ['TAX_RATE_DIFFERS', 'DUPLICATE_KEY']],
      ['create', []],
      [null, ['RATE_INVALID']],
      [null, ['RATE_INVALID']],
    ]);
    expect(rows[2].dto).toEqual({
      name: 'Nevada',
      code: 'Nevada',
      rate: 8.875,
      active: true,
      description: 'Clark county',
    });
  });
});

describe('planListRows review fixes', () => {
  it('a blank description keeps the existing one (match, no write)', () => {
    const idx: ListIndex = {
      categories: [{ id: 1, name: 'Supplies', description: 'Paper and ink' }],
      taxRates: [],
    };
    const rows = planListRows(
      'item-categories',
      readSheetWithSpec(
        LIST_COLUMNS['item-categories'],
        Buffer.from('Category,Description\nSupplies,\n'),
      ).rows,
      idx,
    );
    expect(rows[0]).toMatchObject({ action: 'match', entityId: 1 });
    expect(rows[0].dto).toBeUndefined();
  });

  it('plans a large file in linear time', () => {
    const n = 20000;
    const idx: ListIndex = {
      categories: Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        name: `Cat ${i}`,
        description: null,
      })),
      taxRates: Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        code: `C${i}`,
        name: `Rate ${i}`,
        rate: 1,
      })),
    };
    const cats = [
      'Category',
      ...Array.from({ length: n }, (_, i) => `Cat ${i}`),
    ];
    const rates = [
      'Name,Code,Rate',
      ...Array.from({ length: n }, (_, i) => `Rate ${i},C${i},1`),
    ];
    const started = Date.now();
    const a = planListRows(
      'item-categories',
      readSheetWithSpec(
        LIST_COLUMNS['item-categories'],
        Buffer.from(cats.join('\n')),
      ).rows,
      idx,
    );
    const b = planListRows(
      'tax-rates',
      readSheetWithSpec(
        LIST_COLUMNS['tax-rates'],
        Buffer.from(rates.join('\n')),
      ).rows,
      idx,
    );
    expect(a.every((r) => r.action === 'match')).toBe(true);
    expect(b.every((r) => r.action === 'match')).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
