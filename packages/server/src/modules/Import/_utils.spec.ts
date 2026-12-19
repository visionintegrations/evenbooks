import { aggregate, parseDate, valueParser } from './_utils';
import { addRowErrors, getRowErrors } from '../ob/common/importRowErrors';

describe('aggregate', () => {
  describe('document number normalisation', () => {
    it('should group a numeric cell with the same number as text', () => {
      const input = [
        { no: 1001, vendor: 1, entries: ['a'] },
        { no: '1001', vendor: 1, entries: ['b'] },
        { no: ' 1001 ', vendor: 1, entries: ['c'] },
      ];

      const result = aggregate(input, 'no', 'entries', 'vendor');

      expect(result).toHaveLength(1);
      expect(result[0].entries).toEqual(['a', 'b', 'c']);
    });

    it('should not merge the same number of different parties', () => {
      const input = [
        { no: 1001, vendor: 1, entries: ['a'] },
        { no: '1001', vendor: 2, entries: ['b'] },
      ];

      expect(aggregate(input, 'no', 'entries', 'vendor')).toHaveLength(2);
    });
  });

  describe('basic aggregation', () => {
    it('should aggregate entries with matching comparator attribute', () => {
      const input = [
        { id: 1, name: 'John', entries: ['entry1'] },
        { id: 2, name: 'Jane', entries: ['entry2'] },
        { id: 1, name: 'John', entries: ['entry3'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        id: 1,
        name: 'John',
        entries: ['entry1', 'entry3'],
      });
      expect(result[1]).toEqual({
        id: 2,
        name: 'Jane',
        entries: ['entry2'],
      });
    });

    it('should preserve order of first occurrence', () => {
      const input = [
        { id: 2, entries: ['a'] },
        { id: 1, entries: ['b'] },
        { id: 2, entries: ['c'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result[0].id).toBe(2);
      expect(result[1].id).toBe(1);
    });
  });

  describe('no matching entries', () => {
    it('should return all entries unchanged when no comparator matches', () => {
      const input = [
        { id: 1, name: 'John', entries: ['entry1'] },
        { id: 2, name: 'Jane', entries: ['entry2'] },
        { id: 3, name: 'Bob', entries: ['entry3'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(3);
      expect(result).toEqual(input);
    });
  });

  describe('edge cases', () => {
    it('should return empty array when input is empty', () => {
      const result = aggregate([], 'id', 'entries');

      expect(result).toEqual([]);
      expect(result).toHaveLength(0);
    });

    it('should return single entry unchanged when input has one item', () => {
      const input = [{ id: 1, name: 'John', entries: ['entry1'] }];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: 1,
        name: 'John',
        entries: ['entry1'],
      });
    });

    it('should handle multiple entries with same comparator value', () => {
      const input = [
        { id: 1, entries: ['a'] },
        { id: 1, entries: ['b'] },
        { id: 1, entries: ['c'] },
        { id: 1, entries: ['d'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(1);
      expect(result[0].entries).toEqual(['a', 'b', 'c', 'd']);
    });
  });

  describe('different comparator attributes', () => {
    it('should work with string comparator attribute', () => {
      const input = [
        { name: 'Product A', category: 'Electronics', entries: ['item1'] },
        { name: 'Product B', category: 'Books', entries: ['item2'] },
        { name: 'Product C', category: 'Electronics', entries: ['item3'] },
      ];

      const result = aggregate(input, 'category', 'entries');

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        name: 'Product A',
        category: 'Electronics',
        entries: ['item1', 'item3'],
      });
      expect(result[1]).toEqual({
        name: 'Product B',
        category: 'Books',
        entries: ['item2'],
      });
    });

    it('should not aggregate items with undefined comparator values', () => {
      const input = [
        { id: undefined, entries: ['a'] },
        { id: 1, entries: ['b'] },
        { id: undefined, entries: ['c'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(3);
      // Items with undefined id are NOT aggregated - each remains separate
      expect(result[0].entries).toEqual(['a']);
      expect(result[1].entries).toEqual(['b']);
      expect(result[2].entries).toEqual(['c']);
    });

    it('should handle null comparator values separately', () => {
      const input = [
        { id: null, entries: ['a'] },
        { id: 1, entries: ['b'] },
        { id: null, entries: ['c'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(3);
      expect(result[0].entries).toEqual(['a']);
      expect(result[1].entries).toEqual(['b']);
      expect(result[2].entries).toEqual(['c']);
    });

    it('should not aggregate items missing the comparatorAttr property', () => {
      const input = [
        { id: 1, entries: ['a'] },
        { name: 'No ID', entries: ['b'] }, // missing 'id' property
        { id: 1, entries: ['c'] },
        { entries: ['d'] }, // also missing 'id' property
      ];

      const result = aggregate(input, 'id', 'entries');

      // 3 entries: aggregated id:1, and two separate items without 'id' property
      expect(result).toHaveLength(3);
      // Items with id: 1 are aggregated
      expect(result[0]).toEqual({ id: 1, entries: ['a', 'c'] });
      // Items missing 'id' are NOT aggregated - each remains separate
      expect(result[1]).toEqual({ name: 'No ID', entries: ['b'] });
      expect(result[2]).toEqual({ entries: ['d'] });
    });
  });

  describe('different group attributes', () => {
    it('should work with different groupOn attribute name', () => {
      const input = [
        { id: 1, items: ['item1'] },
        { id: 1, items: ['item2'] },
        { id: 2, items: ['item3'] },
      ];

      const result = aggregate(input, 'id', 'items');

      expect(result).toHaveLength(2);
      expect(result[0].items).toEqual(['item1', 'item2']);
      expect(result[1].items).toEqual(['item3']);
    });
  });

  describe('complex entries', () => {
    it('should aggregate entries containing objects', () => {
      const input = [
        { invoiceId: 'INV-001', entries: [{ itemId: 1, quantity: 2 }] },
        { invoiceId: 'INV-002', entries: [{ itemId: 2, quantity: 1 }] },
        { invoiceId: 'INV-001', entries: [{ itemId: 3, quantity: 5 }] },
      ];

      const result = aggregate(input, 'invoiceId', 'entries');

      expect(result).toHaveLength(2);
      expect(result[0].entries).toEqual([
        { itemId: 1, quantity: 2 },
        { itemId: 3, quantity: 5 },
      ]);
      expect(result[1].entries).toEqual([{ itemId: 2, quantity: 1 }]);
    });

    it('should aggregate entries with multiple items in each entry', () => {
      const input = [
        { id: 1, entries: ['a', 'b'] },
        { id: 1, entries: ['c', 'd'] },
        { id: 2, entries: ['e'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(2);
      expect(result[0].entries).toEqual(['a', 'b', 'c', 'd']);
      expect(result[1].entries).toEqual(['e']);
    });
  });

  describe('numeric comparator values', () => {
    it('should correctly compare numeric values', () => {
      const input = [
        { id: 1, entries: ['a'] },
        { id: 2, entries: ['b'] },
        { id: 1, entries: ['c'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(2);
      expect(result.find((r) => r.id === 1).entries).toEqual(['a', 'c']);
      expect(result.find((r) => r.id === 2).entries).toEqual(['b']);
    });

    it('should treat 0 as a valid comparator value', () => {
      const input = [
        { id: 0, entries: ['a'] },
        { id: 1, entries: ['b'] },
        { id: 0, entries: ['c'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(2);
      expect(result[0].entries).toEqual(['a', 'c']);
      expect(result[1].entries).toEqual(['b']);
    });
  });

  describe('preserving other properties', () => {
    it('should preserve all properties from the first matching entry', () => {
      const input = [
        { id: 1, name: 'First', extra: 'data1', entries: ['a'] },
        { id: 1, name: 'Second', extra: 'data2', entries: ['b'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('First');
      expect(result[0].extra).toBe('data1');
      expect(result[0].entries).toEqual(['a', 'b']);
    });
  });

  describe('empty entries arrays', () => {
    it('should handle empty entries arrays', () => {
      const input = [
        { id: 1, entries: [] },
        { id: 1, entries: ['a'] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(1);
      expect(result[0].entries).toEqual(['a']);
    });

    it('should handle all empty entries arrays', () => {
      const input = [
        { id: 1, entries: [] },
        { id: 1, entries: [] },
      ];

      const result = aggregate(input, 'id', 'entries');

      expect(result).toHaveLength(1);
      expect(result[0].entries).toEqual([]);
    });
  });
});

describe('aggregate with a vendor or customer attribute', () => {
  const row = (no: any, vendorId: any, entry: string) => ({
    no,
    vendorId,
    entries: [entry],
  });
  const run = (rows: any[]) =>
    aggregate(rows, 'no', 'entries', 'vendorId').map((bill) => [
      bill.vendorId,
      bill.entries,
    ]);

  it('should not merge rows of different vendors', () => {
    expect(
      run([row('1', 10, 'a'), row('1', 20, 'b'), row('1', 10, 'c')]),
    ).toEqual([
      [10, ['a', 'c']],
      [20, ['b']],
    ]);
  });

  it('should add a row with a blank vendor to the last bill of the number', () => {
    expect(
      run([row('1', 10, 'a'), row('1', 20, 'b'), row('1', undefined, 'c')]),
    ).toEqual([
      [10, ['a']],
      [20, ['b', 'c']],
    ]);
  });

  it('should not merge rows with a blank number', () => {
    expect(run([row('', 10, 'a'), row('', 10, 'b')])).toHaveLength(2);
  });

  it('should keep the errors of a merged row', () => {
    const second = row('1', undefined, 'b');
    addRowErrors(second, [{ errorCode: 'ValidationError', errorMessage: 'x' }]);
    const [bill] = aggregate(
      [row('1', 10, 'a'), second],
      'no',
      'entries',
      'vendorId',
    );
    expect(getRowErrors(bill)).toHaveLength(1);
  });
});

describe('parseDate', () => {
  it('should format an Excel date serial number as YYYY-MM-DD', () => {
    expect(parseDate(46030)).toBe('2026-01-08');
  });

  it('should drop the time part of the date', () => {
    expect(parseDate(46030.5)).toBe('2026-01-08');
  });

  it('should support the 1904 date system', () => {
    expect(parseDate(44568, true)).toBe('2026-01-08');
    expect(parseDate(44568, false)).toBe('2022-01-07');
  });

  it('should keep non-numeric values untouched', () => {
    expect(parseDate('2026-01-08')).toBe('2026-01-08');
    expect(parseDate(null)).toBeNull();
    expect(parseDate(undefined)).toBeUndefined();
  });

  it('should keep the value when the serial number is out of range', () => {
    expect(parseDate(2958466)).toBe(2958466);
  });
});

describe('valueParser', () => {
  const fields: any = {
    date: { fieldType: 'date', name: 'Date' },
    description: { fieldType: 'text', name: 'Description' },
  };

  it('should parse the serial number of a date field', async () => {
    const parser = valueParser(fields, () => null);

    await expect(parser(46030, 'date')).resolves.toBe('2026-01-08');
  });

  it('should parse the serial number using the 1904 date system', async () => {
    const parser = valueParser(fields, () => null, undefined, true);

    await expect(parser(44568, 'date')).resolves.toBe('2026-01-08');
  });

  it('should keep a text date value untouched', async () => {
    const parser = valueParser(fields, () => null);

    await expect(parser('2026-01-08', 'date')).resolves.toBe('2026-01-08');
  });

  it('should not convert numbers of non-date fields', async () => {
    const parser = valueParser(fields, () => null);

    await expect(parser(46030, 'description')).resolves.toBe(46030);
  });

  describe('enumeration field', () => {
    const enumFields: any = {
      unit: {
        fieldType: 'enumeration',
        name: 'Unit',
        options: [
          { key: 'piece', label: 'Piece' },
          { key: 'kg', label: 'Kilogram (kg)' },
        ],
      },
    };

    it('should match an option by its label', async () => {
      const parser = valueParser(enumFields, () => null);

      await expect(parser('Kilogram (kg)', 'unit')).resolves.toBe('kg');
    });

    it('should match an option by its key, as written by an export', async () => {
      const parser = valueParser(enumFields, () => null);

      await expect(parser('KG', 'unit')).resolves.toBe('kg');
    });

    it('should refuse an unknown value', async () => {
      const parser = valueParser(enumFields, () => null);

      await expect(parser('stone', 'unit')).rejects.toThrow(
        '"stone" is not one of the choices.',
      );
      await expect(parser(5, 'unit')).rejects.toThrow('"5" is not one of');
    });

    it.each(['', ' ', null, undefined])(
      'should leave a blank value (%p) empty',
      async (value) => {
        const parser = valueParser(enumFields, () => null);

        await expect(parser(value, 'unit')).resolves.toBeUndefined();
      },
    );
  });

  describe('boolean field', () => {
    const parser = valueParser(
      { open: { fieldType: 'boolean', name: 'Open' } } as any,
      () => null,
    );

    it.each(['yes', 'TRUE', ' Y ', 't', '1', 1, true])(
      'should read %p as yes',
      async (value) => {
        await expect(parser(value, 'open')).resolves.toBe(true);
      },
    );

    it.each(['No', 'false', 'N', 'f', '0', 0, false])(
      'should read %p as no',
      async (value) => {
        await expect(parser(value, 'open')).resolves.toBe(false);
      },
    );

    it('should refuse any other value and leave a blank one empty', async () => {
      await expect(parser('Delivered', 'open')).rejects.toThrow(
        '"Delivered" is not yes or no.',
      );
      await expect(parser(' ', 'open')).resolves.toBeUndefined();
    });
  });

  describe('relation field', () => {
    const relationFields: any = {
      itemId: {
        fieldType: 'relation',
        name: 'Item',
        relationModel: 'Item',
        relationImportMatch: ['name', 'code'],
      },
    };
    const parserOf = (matches: Record<string, any>[]) => {
      const query = {
        whereRaw: jest.fn(),
        limit: jest.fn().mockResolvedValue(matches),
      };
      const model = { query: jest.fn(() => query) };
      return { model, parser: valueParser(relationFields, () => model) };
    };

    it('should return the id of the one match', async () => {
      await expect(
        parserOf([{ id: 7, name: 'A' }]).parser('A', 'itemId'),
      ).resolves.toBe(7);
    });

    it('should prefer the exact spelling over a case or accent variant', async () => {
      const rows = [
        { id: 1, name: 'Müller' },
        { id: 2, name: 'muller' },
        { id: 3, name: 'Muller' },
      ];
      await expect(parserOf(rows).parser('Muller', 'itemId')).resolves.toBe(3);
    });

    it('should match a difference in letter case only', async () => {
      await expect(
        parserOf([{ id: 4, name: 'ACME' }]).parser('acme', 'itemId'),
      ).resolves.toBe(4);
    });

    it('should refuse a match that differs by accents only', async () => {
      await expect(
        parserOf([{ id: 1, name: 'Muller' }]).parser('Müller', 'itemId'),
      ).rejects.toThrow('nothing matches "Müller".');
    });

    it('should refuse a value that matches nothing', async () => {
      await expect(parserOf([]).parser(' A ', 'itemId')).rejects.toThrow(
        'nothing matches "A".',
      );
    });

    it('should refuse a value that matches more than one record', async () => {
      await expect(
        parserOf([
          { id: 7, name: 'A' },
          { id: 8, name: 'A' },
        ]).parser('A', 'itemId'),
      ).rejects.toThrow('"A" matches more than one record.');
    });

    it.each(['', '  ', null, undefined])(
      'should leave a blank value (%p) empty without a search',
      async (value) => {
        const { model, parser } = parserOf([{ id: 7 }]);

        await expect(parser(value, 'itemId')).resolves.toBeUndefined();
        expect(model.query).not.toHaveBeenCalled();
      },
    );
  });
});
