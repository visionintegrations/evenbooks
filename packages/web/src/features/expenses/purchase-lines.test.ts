import { describe, expect, it } from 'vitest';
import {
  categoryRowsFrom,
  itemRowsFrom,
  formatMoneyCell,
  itemCents,
  itemSubCent,
  lineProblems,
  moneyCents,
  newCategoryRow,
  newItemRow,
  purchaseTotals,
  sharedClass,
  toCategoryLines,
  toItemLines,
} from './purchase-lines';

const cat = (accountId: string, amount: string, extra = {}) => ({
  ...newCategoryRow(),
  accountId,
  amount,
  ...extra,
});
const item = (productId: string, qty: string, rate: string, extra = {}) => ({
  ...newItemRow(),
  productId,
  qty,
  rate,
  ...extra,
});

describe('money cells', () => {
  it('parses to cents, half away from zero, never through float * 100', () => {
    expect(moneyCents('1.005')).toBe(101);
    expect(moneyCents('12.345')).toBe(1235);
    expect(moneyCents('1,250.50')).toBe(125050);
    expect(moneyCents('108*1.085')).toBe(11718);
    expect(moneyCents('')).toBe(0);
  });

  it('formats a money cell with the same rounding as the cents (120.455 → 120.46)', () => {
    expect(formatMoneyCell('100+20.455')).toBe('120.46');
    expect(formatMoneyCell('1.005')).toBe('1.01');
    expect(formatMoneyCell('abc')).toBe('abc');
    expect(formatMoneyCell('')).toBe('');
  });

  it('rounds each item line to the cent; qty defaults to 1', () => {
    expect(itemCents(item('p', '3', '0.335'))).toBe(101);
    expect(itemCents(item('p', '', '19.99'))).toBe(1999);
    expect(itemCents(item('p', '2', ''))).toBe(0);
  });

  it('sums category and item lines in integer cents', () => {
    const t = purchaseTotals([cat('a', '0.1'), cat('b', '0.2')], [item('p', '3', '0.335')]);
    expect(t).toEqual({ categories: 30, items: 101, total: 131 });
  });
});

describe('lineProblems', () => {
  it('needs at least one line', () => {
    expect(lineProblems([newCategoryRow()], [newItemRow()])[0]!.message).toMatch(/at least one/);
  });
  it('needs a category on a used line and a positive total', () => {
    expect(lineProblems([cat('', '10')]).map((p) => p.message)).toEqual([
      'Choose a category on category line 1',
    ]);
    expect(lineProblems([cat('a', '0')]).map((p) => p.message)).toEqual(['The total must be more than zero']);
    expect(lineProblems([cat('a', '-5')]).map((p) => p.message)).toEqual([
      'The total must be more than zero',
    ]);
    expect(lineProblems([cat('a', 'abc')])[0]!.message).toMatch(/valid amount/);
  });
  it('needs a product on a used item line', () => {
    expect(lineProblems([newCategoryRow()], [item('', '1', '5')])[0]!.message).toMatch(/product or service/);
  });
  it('accepts a valid mix', () => {
    expect(lineProblems([cat('a', '10'), newCategoryRow()], [item('p', '2', '5'), newItemRow()])).toEqual([]);
  });
});

describe('line mapping', () => {
  it('drops blank rows and converts amounts to cents', () => {
    expect(
      toCategoryLines([cat('7', '120', { description: ' paper ', classId: '3' }), newCategoryRow()]),
    ).toEqual([{ accountId: '7', description: 'paper', amount: 12000, classId: '3' }]);
  });
  it('applies the header class when classes are per transaction', () => {
    const rows = [cat('7', '1', { classId: '3' }), cat('8', '2')];
    expect(toCategoryLines(rows, { headerClassId: '9', perTransaction: true }).map((l) => l.classId)).toEqual(
      ['9', '9'],
    );
    expect(
      toCategoryLines(rows, { headerClassId: '9', perTransaction: false }).map((l) => l.classId),
    ).toEqual(['3', null]);
  });
  it('fills a blank description from the fallback (bill category lines need one)', () => {
    const lines = toCategoryLines(
      [cat('7', '1'), cat('8', '2', { description: 'own' })],
      undefined,
      (id) => `Account ${id}`,
    );
    expect(lines.map((l) => l.description)).toEqual(['Account 7', 'own']);
  });
  it('maps item lines with qty defaulting to 1', () => {
    expect(toItemLines([item('5', '', '19.99', { description: 'Tape' })])).toEqual([
      { productId: '5', description: 'Tape', qty: 1, rate: 19.99, classId: null },
    ]);
  });
  it('round-trips saved lines into rows plus a blank row', () => {
    const rows = categoryRowsFrom([{ accountId: '7', description: 'x', amount: 1235, classId: null }]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.amount).toBe('12.35');
    expect(toCategoryLines(rows)[0]!.amount).toBe(1235);
  });
  it('M7-3c: keeps the saved line entry id through rows and back (blank rows have none)', () => {
    const cats = categoryRowsFrom([
      { entryId: '41', accountId: '7', description: 'x', amount: 100, classId: null },
    ]);
    expect(cats.map((r) => r.entryId)).toEqual(['41', undefined]);
    expect(toCategoryLines(cats)[0]!.entryId).toBe('41');
    const items = itemRowsFrom([
      { entryId: '42', productId: '5', description: '', qty: 2, rate: 3, classId: null },
    ]);
    expect(toItemLines(items)).toEqual([
      { entryId: '42', productId: '5', description: '', qty: 2, rate: 3, classId: null },
    ]);
  });
  it('sharedClass returns the class every line has, else blank', () => {
    expect(sharedClass([{ classId: '1' }, { classId: '1' }])).toBe('1');
    expect(sharedClass([{ classId: '1' }, { classId: null }])).toBe('');
  });
});

describe('itemSubCent', () => {
  it('warns when qty × rate is not whole cents', () => {
    expect(itemSubCent(item('p', '3', '0.125'))).toBe(true);
    expect(itemSubCent(item('p', '2', '0.125'))).toBe(false);
    expect(itemSubCent(item('p', '', '0.125'))).toBe(true); // qty defaults to 1
    expect(itemSubCent(item('p', '1', ''))).toBe(false);
  });
});

describe('billable lines (M7-3b)', () => {
  it('a billable line needs a customer', () => {
    expect(lineProblems([cat('a1', '10', { billable: true })])).toEqual([
      { field: 'lines', message: 'Choose a customer for billable category line 1' },
    ]);
    expect(lineProblems([], [item('p1', '1', '5', { billable: true })])).toEqual([
      { field: 'lines', message: 'Choose a customer for billable item line 1' },
    ]);
    expect(lineProblems([cat('a1', '10', { billable: true, customerId: 'c1' })])).toEqual([]);
  });

  it('a ticked Billable box makes an otherwise empty row count as used', () => {
    expect(lineProblems([cat('a1', '10'), cat('', '', { billable: true })])).toEqual([
      { field: 'lines', message: 'Choose a category on category line 2' },
      { field: 'lines', message: 'Choose a customer for billable category line 2' },
    ]);
  });

  it('sends billable fields only when the setting is on; the customer only for billable lines', () => {
    const rows = [
      cat('a1', '10', { billable: true, customerId: 'c1' }),
      cat('a2', '5', { billable: false, customerId: 'c2' }),
    ];
    expect(toCategoryLines(rows)[0]).not.toHaveProperty('billable');
    const tags = { headerClassId: '', perTransaction: false, billable: true };
    expect(toCategoryLines(rows, tags).map((l) => [l.billable, l.billableCustomerId])).toEqual([
      [true, 'c1'],
      [false, null],
    ]);
    expect(toItemLines([item('p1', '1', '5', { billable: true, customerId: 'c3' })], tags)[0]).toMatchObject({
      billable: true,
      billableCustomerId: 'c3',
    });
  });

  it('loads saved billable lines back into rows', () => {
    const rows = categoryRowsFrom([
      {
        accountId: 'a1',
        description: '',
        amount: 100,
        classId: null,
        billable: true,
        billableCustomerId: 'c1',
      },
      { accountId: 'a2', description: '', amount: 100, classId: null },
    ]);
    expect(rows.map((r) => [r.billable, r.customerId])).toEqual([
      [true, 'c1'],
      [false, ''],
      [false, ''],
    ]);
  });
});

describe('negative lines (discounts, deductions)', () => {
  const stock = { inventory: (id: string) => id === 'stock' };

  it('accepts negative category and non-stock item lines, with the sign kept in totals and lines', () => {
    const cats = [cat('a', '100'), cat('b', '-10.005')];
    const items = [item('p', '2', '-5'), item('p', '-1', '3')];
    expect(lineProblems(cats, items, undefined, stock)).toEqual([]);
    expect(purchaseTotals(cats, items)).toEqual({ categories: 8999, items: -1300, total: 7699 });
    expect(toCategoryLines(cats)[1]!.amount).toBe(-1001);
    expect(formatMoneyCell('-5')).toBe('-5.00');
  });

  it('refuses a negative quantity or rate on an inventory item', () => {
    for (const row of [item('stock', '-1', '5'), item('stock', '1', '-5'), item('stock', '-1', '-5')]) {
      expect(lineProblems([cat('a', '100')], [row], undefined, stock)[0]!.message).toMatch(/inventory item/);
    }
  });

  it('refuses a negative billable line', () => {
    const row = cat('a', '-5', { billable: true, customerId: 'c1' });
    expect(lineProblems([cat('a', '100'), row])[0]!.message).toMatch(/billed to a customer/);
  });

  it('lets a bill total zero but not go below it', () => {
    const rules = { allowZeroTotal: true };
    expect(lineProblems([cat('a', '5'), cat('b', '-5')], [], undefined, rules)).toEqual([]);
    expect(lineProblems([cat('a', '-5')], [], undefined, rules)[0]!.message).toMatch(/below zero/);
  });

  it('keeps refusing negative lines where the server does (purchase orders)', () => {
    const rules = { noNegatives: true };
    expect(lineProblems([cat('a', '-5')], [], undefined, rules)[0]!.message).toMatch(/negative/);
    expect(lineProblems([], [item('p', '1', '-5')], undefined, rules)[0]!.message).toMatch(/negative/);
  });

  it('refuses a category line on the payment account itself', () => {
    const problems = lineProblems([cat('chk', '5')], [], undefined, { payAccountId: 'chk' });
    expect(problems[0]!.message).toMatch(/payment account/);
  });
});
