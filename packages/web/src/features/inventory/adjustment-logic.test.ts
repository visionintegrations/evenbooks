import { describe, expect, it } from 'vitest';
import type { Account, Item } from '@/data/types';
import {
  adjustmentAccounts,
  adjustmentProblems,
  belowZeroRowErrors,
  blankAdjRow,
  defaultAdjustmentAccount,
  inventoryItems,
  parseQty,
  pickItem,
  setChange,
  setNewQty,
  toAdjustmentInput,
  type AdjRow,
} from './adjustment-logic';

const item = (over: Partial<Item>): Item => ({
  id: '1',
  name: 'Shelf bracket',
  sku: '',
  type: 'inventory',
  active: true,
  sellable: true,
  salesDescription: 'Steel shelf bracket',
  salesPrice: 900,
  incomeAccountId: null,
  salesTaxRateId: null,
  purchasable: true,
  purchaseDescription: 'Bracket, bulk',
  cost: 500,
  expenseAccountId: null,
  inventoryAccountId: '9',
  qtyOnHand: 10,
  reorderPoint: null,
  ...over,
});
const bracket = item({});
const hinge = item({ id: '2', name: 'Door hinge', qtyOnHand: 0, cost: null });
const items = [bracket, hinge, item({ id: '3', name: 'Install', type: 'service', qtyOnHand: null })];

const acct = (id: string, name: string, accountType: string, active = true): Account =>
  ({ id, name, accountType, active, code: '', detailType: null, parentId: null, description: '' }) as Account;

const row = (over: Partial<AdjRow>): AdjRow => ({ ...blankAdjRow(), ...over });

describe('adjustment logic (M8 P8, G19)', () => {
  it('parses whole quantities only', () => {
    expect(parseQty('')).toBeNull();
    expect(parseQty(' 12 ')).toBe(12);
    expect(parseQty('-3')).toBe(-3);
    expect(parseQty('+4')).toBe(4);
    expect(parseQty('1.5')).toBeNaN();
    expect(parseQty('abc')).toBeNaN();
  });

  it('offers active inventory products and cost of goods sold or expense accounts', () => {
    expect(inventoryItems(items).map((i) => i.id)).toEqual(['1', '2']);
    const accounts = [
      acct('a', 'Cost of Goods Sold', 'cost-of-goods-sold'),
      acct('b', 'Inventory Shrinkage', 'cost-of-goods-sold'),
      acct('c', 'Repairs', 'expense'),
      acct('d', 'Checking', 'bank'),
      acct('e', 'Old shrink', 'other-expense', false),
    ];
    expect(adjustmentAccounts(accounts).map((a) => a.id)).toEqual(['a', 'b', 'c']);
    expect(defaultAdjustmentAccount(accounts)).toBe('b');
    expect(defaultAdjustmentAccount(accounts.filter((a) => a.id !== 'b'))).toBe('a');
    expect(defaultAdjustmentAccount([acct('c', 'Repairs', 'expense')])).toBe('');
  });

  it('picking a product fills the purchase cost and clears the quantities', () => {
    const r = pickItem(row({ newQty: '4', change: '2' }), bracket);
    expect(r).toMatchObject({
      itemId: '1',
      newQty: '',
      change: '',
      unitCost: '5.00',
    });
    expect(pickItem(row({}), hinge).unitCost).toBe('');
  });

  it('keeps new qty and change in sync both ways', () => {
    const r = pickItem(row({}), bracket);
    expect(setNewQty(r, '7', 10)).toMatchObject({ newQty: '7', change: '-3' });
    expect(setChange(r, '5', 10)).toMatchObject({ newQty: '15', change: '5' });
    expect(setChange(r, '', 10)).toMatchObject({ newQty: '', change: '' });
    // Not a whole number: the other field is left as is until it parses.
    expect(setNewQty(row({ change: '2' }), '1.5', 10)).toMatchObject({ newQty: '1.5', change: '2' });
  });

  it('validates the form and every line', () => {
    const empty = adjustmentProblems({ date: '', accountId: '', rows: [blankAdjRow()], items });
    expect(empty.errors).toMatchObject({
      date: expect.any(String),
      accountId: expect.any(String),
      lines: expect.any(String),
    });

    const rows = [
      row({ key: 'r1', itemId: '1', newQty: '-1', change: '-11' }),
      row({ key: 'r2', itemId: '2', newQty: '3', change: '3', unitCost: '' }),
      row({ key: 'r3', itemId: '1', newQty: '12', change: '2', unitCost: '5.001' }),
      row({ key: 'r4', itemId: '4', change: '1.5' }),
    ];
    const p = adjustmentProblems({ date: '2026-12-01', accountId: 'b', rows, items });
    expect(p.errors.lines).toBeUndefined();
    expect(p.rowErrors.r1).toMatch(/below zero/);
    expect(p.rowErrors.r2).toMatch(/unit cost/i);
    expect(p.rowErrors.r3).toMatch(/already|once/);
    expect(p.rowErrors.r4).toMatch(/whole number/);
  });

  it('ignores zero-change lines and builds the engine input with cost on increases only', () => {
    const rows = [
      row({ itemId: '1', newQty: '7', change: '-3', unitCost: '5.00' }),
      row({ itemId: '2', newQty: '4', change: '4', unitCost: '2.50' }),
      row({ itemId: '', change: '' }),
      row({ itemId: '1', change: '0' }),
    ];
    const p = adjustmentProblems({ date: '2026-12-01', accountId: 'b', rows: rows.slice(0, 3), items });
    expect(p.errors).toEqual({});
    expect(p.rowErrors).toEqual({});
    expect(
      toAdjustmentInput({
        date: '2026-12-01',
        accountId: 'b',
        referenceNo: ' ADJ-1 ',
        memo: '',
        rows: rows.slice(0, 3),
      }),
    ).toEqual({
      date: '2026-12-01',
      referenceNo: 'ADJ-1',
      adjustmentAccountId: 'b',
      memo: '',
      lines: [
        { itemId: '1', quantityChange: -3, unitCost: null },
        { itemId: '2', quantityChange: 4, unitCost: 250 },
      ],
    });
  });

  it('maps the engine below-zero payload onto the lines', () => {
    const rows = [row({ key: 'r1', itemId: '1' }), row({ key: 'r2', itemId: '2' })];
    expect(belowZeroRowErrors([{ itemId: '2', quantityOnHand: 0, quantityChange: -4 }], rows)).toEqual({
      r2: 'Only 0 on hand: a change of -4 would take quantity below zero.',
    });
  });

  it('explains a backdated decrease by the quantity available on its date', () => {
    const rows = [row({ key: 'r1', itemId: '1' })];
    expect(
      belowZeroRowErrors(
        [{ itemId: '1', quantityOnHand: 10, quantityChange: -3, quantityAvailable: 0, date: '2026-12-01' }],
        rows,
      ),
    ).toEqual({
      r1: 'Only 0 can be removed as of 2026-12-01 (later stock would go below zero): a change of -3 is too large.',
    });
  });

  it('has no description field: the engine does not store one per line', () => {
    expect(blankAdjRow()).not.toHaveProperty('description');
    expect(pickItem(row({}), bracket)).not.toHaveProperty('description');
  });
});
