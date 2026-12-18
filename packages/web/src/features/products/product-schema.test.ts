import { describe, expect, it } from 'vitest';
import type { Account, Item } from '@/data/types';
import {
  changeType,
  emptyProduct,
  filterItems,
  itemToForm,
  toItemInput,
  validateProduct,
} from './product-schema';

const acc = (id: string, name: string, accountType: string, active = true): Account => ({
  id,
  name,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active,
  balance: null,
  balanceSheet: false,
  system: false,
});

const ACCOUNTS = [
  acc('inc0', 'Old income', 'income', false),
  acc('inc1', 'Sales of Product Income', 'income'),
  acc('inc2', 'Sales of Service Income', 'income'),
  acc('exp1', 'Office expenses', 'expense'),
  acc('cogs', 'Cost of Goods Sold', 'cost-of-goods-sold'),
  acc('inv', 'Inventory Asset', 'inventory'),
  acc('bank', 'Checking', 'bank'),
];

const item = (extra: Partial<Item>): Item => ({
  id: '1',
  name: 'Widget',
  sku: 'W-1',
  type: 'service',
  active: true,
  sellable: true,
  salesDescription: '',
  salesPrice: 1000,
  incomeAccountId: 'inc1',
  salesTaxRateId: null,
  purchasable: false,
  purchaseDescription: '',
  cost: null,
  expenseAccountId: null,
  inventoryAccountId: null,
  qtyOnHand: null,
  reorderPoint: null,
  ...extra,
});

describe('product form', () => {
  it('defaults: service income account, inventory gets both sides, COGS and the inventory asset', () => {
    const svc = emptyProduct('service', ACCOUNTS);
    expect(svc).toMatchObject({ sellable: true, purchasable: false, incomeAccountId: 'inc2' });
    expect(svc.inventoryAccountId).toBe('');
    const inv = emptyProduct('inventory', ACCOUNTS);
    expect(inv).toMatchObject({
      sellable: true,
      purchasable: true,
      incomeAccountId: 'inc1',
      expenseAccountId: 'cogs',
      inventoryAccountId: 'inv',
    });
  });

  it('switching to inventory turns both sides on and moves a non-COGS expense account to COGS', () => {
    const v = { ...emptyProduct('non-inventory', ACCOUNTS), purchasable: false, expenseAccountId: 'exp1' };
    expect(changeType(v, 'inventory', ACCOUNTS)).toMatchObject({
      type: 'inventory',
      sellable: true,
      purchasable: true,
      expenseAccountId: 'cogs',
      inventoryAccountId: 'inv',
    });
    expect(changeType(v, 'service', ACCOUNTS).purchasable).toBe(false);
  });

  describe('G39 saved default accounts', () => {
    const MORE = [
      ...ACCOUNTS,
      acc('inc3', 'Retail sales', 'income'),
      acc('cogs2', 'Purchases for resale', 'cost-of-goods-sold'),
      acc('inv2', 'Warehouse stock', 'inventory'),
      acc('inv0', 'Closed stock', 'inventory', false),
    ];
    const saved = { incomeAccountId: 'inc3', costAccountId: 'cogs2', inventoryAccountId: 'inv2' };

    it('a new inventory item takes all three saved accounts', () => {
      expect(emptyProduct('inventory', MORE, saved)).toMatchObject({
        incomeAccountId: 'inc3',
        expenseAccountId: 'cogs2',
        inventoryAccountId: 'inv2',
      });
    });

    it('non-inventory takes the saved income account only; services keep the service income rule', () => {
      expect(emptyProduct('non-inventory', MORE, saved)).toMatchObject({
        incomeAccountId: 'inc3',
        expenseAccountId: 'exp1',
        inventoryAccountId: '',
      });
      expect(emptyProduct('service', MORE, saved)).toMatchObject({
        incomeAccountId: 'inc2',
        expenseAccountId: 'exp1',
      });
    });

    it('falls back to the usual defaults when a saved account is unset, missing, inactive or the wrong type', () => {
      const fallback = { incomeAccountId: 'inc1', expenseAccountId: 'cogs', inventoryAccountId: 'inv' };
      expect(emptyProduct('inventory', MORE, {})).toMatchObject(fallback);
      expect(
        emptyProduct('inventory', MORE, {
          incomeAccountId: 'gone',
          costAccountId: 'bank',
          inventoryAccountId: 'inv0',
        }),
      ).toMatchObject(fallback);
      expect(
        emptyProduct('inventory', MORE, {
          incomeAccountId: 'inc0',
          costAccountId: null,
          inventoryAccountId: null,
        }),
      ).toMatchObject(fallback);
    });

    it('switching to inventory takes the saved cost and inventory accounts', () => {
      const v = emptyProduct('non-inventory', MORE, saved);
      expect(changeType(v, 'inventory', MORE, saved)).toMatchObject({
        expenseAccountId: 'cogs2',
        inventoryAccountId: 'inv2',
      });
    });
  });

  it('validates name, money, accounts and at least one side', () => {
    const v = { ...emptyProduct('service', ACCOUNTS), salesPrice: '-1', incomeAccountId: '' };
    expect(validateProduct(v)).toEqual({
      name: 'Enter a name',
      salesPrice: 'Enter a price of 0 or more',
      incomeAccountId: 'Choose an income account',
    });
    expect(validateProduct({ ...v, name: 'x', sellable: false })).toEqual({
      sellable: 'Choose whether you sell this, purchase it, or both',
    });
    const inv = { ...emptyProduct('inventory', ACCOUNTS), name: 'x', reorderPoint: 'ten', cost: 'abc' };
    expect(validateProduct(inv)).toEqual({
      reorderPoint: 'Enter a number of 0 or more',
      cost: 'Enter a cost of 0 or more',
    });
  });

  it('maps to ItemInput in cents and clears the side that is off', () => {
    const v = {
      ...emptyProduct('service', ACCOUNTS),
      name: ' Design hour ',
      sku: ' DS-1 ',
      salesPrice: '1,085.505',
      salesTaxRateId: '3',
      purchaseDescription: 'kept out',
      cost: '4',
    };
    expect(toItemInput(v)).toEqual({
      name: 'Design hour',
      sku: 'DS-1',
      type: 'service',
      sellable: true,
      salesDescription: '',
      salesPrice: 108551,
      incomeAccountId: 'inc2',
      salesTaxRateId: '3',
      purchasable: false,
      purchaseDescription: '',
      cost: null,
      expenseAccountId: null,
      inventoryAccountId: null,
      reorderPoint: null,
    });
    const inv = toItemInput({
      ...emptyProduct('inventory', ACCOUNTS),
      name: 'Chair',
      reorderPoint: '5',
      cost: '',
    });
    expect(inv).toMatchObject({ inventoryAccountId: 'inv', reorderPoint: 5, cost: null, salesPrice: null });
  });

  it('round-trips a saved item through the form', () => {
    const saved = item({
      type: 'inventory',
      purchasable: true,
      cost: 425,
      expenseAccountId: 'cogs',
      inventoryAccountId: 'inv',
      reorderPoint: 5,
      salesPrice: 123456,
    });
    const f = itemToForm(saved);
    expect(f).toMatchObject({ salesPrice: '1,234.56', cost: '4.25', reorderPoint: '5' });
    const { id: _i, active: _a, qtyOnHand: _q, ...input } = saved;
    expect(toItemInput(f)).toEqual(input);
  });

  it('filters by status, type and search (name, SKU, description)', () => {
    const items = [
      item({ id: '1', name: 'Alpha', sku: 'A-1' }),
      item({ id: '2', name: 'Beta', active: false, type: 'inventory' }),
      item({ id: '3', name: 'Gamma', salesDescription: 'blue alpha' }),
    ];
    const ids = (f: Parameters<typeof filterItems>[1]) => filterItems(items, f).map((i) => i.id);
    expect(ids({ status: 'active', type: 'all', search: '' })).toEqual(['1', '3']);
    expect(ids({ status: 'inactive', type: 'all', search: '' })).toEqual(['2']);
    expect(ids({ status: 'all', type: 'inventory', search: '' })).toEqual(['2']);
    expect(ids({ status: 'all', type: 'all', search: 'alpha' })).toEqual(['1', '3']);
    expect(ids({ status: 'all', type: 'all', search: 'a-1' })).toEqual(['1']);
  });
});
