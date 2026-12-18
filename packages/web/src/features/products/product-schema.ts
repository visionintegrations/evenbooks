/**
 * Products and services form (spec 4.3): form values ↔ `ItemInput`, validation and list filters. Pure; money cells
 * stay strings while editing and become integer cents through `parseMoney`.
 */
import type { Account, Item, ItemInput, ItemType } from '@/data/types';
import { formatMoney, parseMoney } from '@/lib/money';

export const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  inventory: 'Inventory',
  'non-inventory': 'Non-inventory',
  service: 'Service',
};

export const ITEM_TYPE_HELP: Record<ItemType, string> = {
  inventory: 'Products you buy and/or sell and that you track quantities of.',
  'non-inventory': 'Products you buy and/or sell but don’t need to (or can’t) track quantities of.',
  service: 'Services that you provide to customers.',
};

export const INCOME_TYPES = ['income', 'other-income'];
export const EXPENSE_TYPES = ['expense', 'other-expense', 'cost-of-goods-sold'];
export const INVENTORY_TYPES = ['inventory'];

export interface ProductFormValues {
  type: ItemType;
  name: string;
  sku: string;
  reorderPoint: string;
  inventoryAccountId: string;
  sellable: boolean;
  salesDescription: string;
  salesPrice: string;
  incomeAccountId: string;
  salesTaxRateId: string;
  purchasable: boolean;
  purchaseDescription: string;
  cost: string;
  expenseAccountId: string;
}

const moneyText = (c: number | null) => (c === null ? '' : formatMoney(c));

const firstOf = (accounts: Account[], types: string[], prefer?: (a: Account) => boolean) => {
  const usable = accounts.filter((a) => a.active && types.includes(a.accountType));
  return ((prefer && usable.find(prefer)) ?? usable[0])?.id ?? '';
};

/** Default accounts saved in Settings → Sales → Products and services (G39); null or missing = automatic. */
export interface ItemAccountDefaults {
  incomeAccountId?: string | null;
  costAccountId?: string | null;
  inventoryAccountId?: string | null;
}

/** The saved account when it is an active account of the field's types, else the automatic choice. */
const savedOr = (
  accounts: Account[],
  types: string[],
  id: string | null | undefined,
  fallback: () => string,
) => (id && accounts.find((a) => a.id === id && a.active && types.includes(a.accountType))?.id) || fallback();

const defaultCost = (accounts: Account[], d: ItemAccountDefaults) =>
  savedOr(accounts, EXPENSE_TYPES, d.costAccountId, () =>
    firstOf(accounts, EXPENSE_TYPES, (a) => a.accountType === 'cost-of-goods-sold'),
  );

const defaultInventory = (accounts: Account[], d: ItemAccountDefaults) =>
  savedOr(accounts, INVENTORY_TYPES, d.inventoryAccountId, () => firstOf(accounts, INVENTORY_TYPES));

/**
 * A new item of the chosen type. Saved defaults apply to products (income), inventory items (cost and inventory
 * asset); otherwise service or product income, expense or cost of goods sold, and the first inventory account.
 */
export function emptyProduct(
  type: ItemType,
  accounts: Account[],
  defaults: ItemAccountDefaults = {},
): ProductFormValues {
  const inventory = type === 'inventory';
  const autoIncome = () =>
    firstOf(accounts, INCOME_TYPES, (a) =>
      type === 'service' ? /service/i.test(a.name) : /product/i.test(a.name),
    );
  return {
    type,
    name: '',
    sku: '',
    reorderPoint: '',
    inventoryAccountId: inventory ? defaultInventory(accounts, defaults) : '',
    sellable: true,
    salesDescription: '',
    salesPrice: '',
    incomeAccountId:
      type === 'service'
        ? autoIncome()
        : savedOr(accounts, INCOME_TYPES, defaults.incomeAccountId, autoIncome),
    salesTaxRateId: '',
    purchasable: inventory,
    purchaseDescription: '',
    cost: '',
    expenseAccountId: inventory
      ? defaultCost(accounts, defaults)
      : firstOf(accounts, EXPENSE_TYPES, (a) => a.accountType === 'expense'),
  };
}

export function itemToForm(i: Item): ProductFormValues {
  return {
    type: i.type,
    name: i.name,
    sku: i.sku,
    reorderPoint: i.reorderPoint === null ? '' : String(i.reorderPoint),
    inventoryAccountId: i.inventoryAccountId ?? '',
    sellable: i.sellable,
    salesDescription: i.salesDescription,
    salesPrice: moneyText(i.salesPrice),
    incomeAccountId: i.incomeAccountId ?? '',
    salesTaxRateId: i.salesTaxRateId ?? '',
    purchasable: i.purchasable,
    purchaseDescription: i.purchaseDescription,
    cost: moneyText(i.cost),
    expenseAccountId: i.expenseAccountId ?? '',
  };
}

/** Changing the type keeps what was typed; inventory turns both sides on and fills the inventory account. */
export function changeType(
  v: ProductFormValues,
  type: ItemType,
  accounts: Account[],
  defaults: ItemAccountDefaults = {},
): ProductFormValues {
  if (type !== 'inventory') return { ...v, type };
  const cogs = accounts.find((a) => a.id === v.expenseAccountId)?.accountType === 'cost-of-goods-sold';
  return {
    ...v,
    type,
    sellable: true,
    purchasable: true,
    inventoryAccountId: v.inventoryAccountId || defaultInventory(accounts, defaults),
    expenseAccountId: cogs ? v.expenseAccountId : defaultCost(accounts, defaults),
  };
}

const money = (text: string): number | null | 'invalid' => {
  if (!text.trim()) return null;
  const c = parseMoney(text);
  return c === null || c < 0 ? 'invalid' : c;
};

export function validateProduct(v: ProductFormValues): Record<string, string> {
  const e: Record<string, string> = {};
  if (!v.name.trim()) e.name = 'Enter a name';
  else if (v.name.trim().length > 255) e.name = 'Use 255 characters or fewer';
  if (v.sku.trim().length > 255) e.sku = 'Use 255 characters or fewer';
  const inventory = v.type === 'inventory';
  if (inventory) {
    if (!v.inventoryAccountId) e.inventoryAccountId = 'Choose an inventory asset account';
    if (v.reorderPoint.trim() && !/^\d+(\.\d+)?$/.test(v.reorderPoint.trim()))
      e.reorderPoint = 'Enter a number of 0 or more';
  }
  if (!v.sellable && !v.purchasable) e.sellable = 'Choose whether you sell this, purchase it, or both';
  if (v.sellable) {
    if (money(v.salesPrice) === 'invalid') e.salesPrice = 'Enter a price of 0 or more';
    if (!v.incomeAccountId) e.incomeAccountId = 'Choose an income account';
  }
  if (v.purchasable) {
    if (money(v.cost) === 'invalid') e.cost = 'Enter a cost of 0 or more';
    if (!v.expenseAccountId) e.expenseAccountId = 'Choose an expense account';
  }
  return e;
}

/** Valid form → data-source input. Fields of a side that is off are cleared. */
export function toItemInput(v: ProductFormValues): ItemInput {
  const inventory = v.type === 'inventory';
  const c = (text: string) => {
    const m = money(text);
    return m === 'invalid' ? null : m;
  };
  return {
    name: v.name.trim(),
    sku: v.sku.trim(),
    type: v.type,
    sellable: v.sellable,
    salesDescription: v.sellable ? v.salesDescription.trim() : '',
    salesPrice: v.sellable ? c(v.salesPrice) : null,
    incomeAccountId: v.sellable ? v.incomeAccountId || null : null,
    salesTaxRateId: v.sellable ? v.salesTaxRateId || null : null,
    purchasable: v.purchasable,
    purchaseDescription: v.purchasable ? v.purchaseDescription.trim() : '',
    cost: v.purchasable ? c(v.cost) : null,
    expenseAccountId: v.purchasable ? v.expenseAccountId || null : null,
    inventoryAccountId: inventory ? v.inventoryAccountId || null : null,
    reorderPoint: inventory && v.reorderPoint.trim() ? Number(v.reorderPoint.trim()) : null,
  };
}

export type ItemStatusFilter = 'active' | 'inactive' | 'all';

export function filterItems(
  items: Item[],
  f: { status: ItemStatusFilter; type: ItemType | 'all'; search: string },
): Item[] {
  const s = f.search.trim().toLowerCase();
  return items.filter(
    (i) =>
      (f.status === 'all' || (f.status === 'active') === i.active) &&
      (f.type === 'all' || i.type === f.type) &&
      (!s ||
        i.name.toLowerCase().includes(s) ||
        i.sku.toLowerCase().includes(s) ||
        i.salesDescription.toLowerCase().includes(s)),
  );
}
