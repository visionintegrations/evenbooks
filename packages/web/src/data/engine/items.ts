/**
 * Engine products and services (`/api/items`). Bodies follow `CommandItemDto` field by field; edits re-send every
 * field (the engine replaces them). Inactive items only come back with `inactive_mode=true`.
 */
import { bool, centsToNumber, str, toCents } from '@/lib/api/normalize';
import type { Item, ItemInput, ItemType } from '../types';
import { LIST_LIMIT } from '../types';
import { toMills } from '@/lib/rate';
import { request } from './http';

export interface RawItemRow {
  id: number;
  name: string;
  type?: string;
  code?: string | null;
  active?: boolean | number;
  sellable?: boolean | number;
  sellPrice?: number | null;
  sellAccountId?: number | null;
  sellDescription?: string | null;
  sellTaxRateId?: number | null;
  purchasable?: boolean | number;
  costPrice?: number | null;
  costAccountId?: number | null;
  purchaseDescription?: string | null;
  inventoryAccountId?: number | null;
  quantityOnHand?: number | null;
  reorderPoint?: number | null;
}

const id = (v: number | null | undefined) => (v === null || v === undefined ? null : String(v));
const money = (v: number | null | undefined) => (v === null || v === undefined ? null : toCents(v));
const itemType = (t?: string): ItemType => (t === 'inventory' || t === 'non-inventory' ? t : 'service');

export function mapItemRow(r: RawItemRow): Item {
  const type = itemType(r.type);
  return {
    id: String(r.id),
    name: r.name,
    sku: str(r.code) ?? '',
    type,
    active: r.active === undefined || bool(r.active),
    sellable: bool(r.sellable),
    salesDescription: str(r.sellDescription) ?? '',
    salesPrice: money(r.sellPrice),
    salesPriceMills: toMills(r.sellPrice),
    incomeAccountId: id(r.sellAccountId),
    salesTaxRateId: id(r.sellTaxRateId),
    purchasable: bool(r.purchasable),
    purchaseDescription: str(r.purchaseDescription) ?? '',
    cost: money(r.costPrice),
    expenseAccountId: id(r.costAccountId),
    inventoryAccountId: type === 'inventory' ? id(r.inventoryAccountId) : null,
    qtyOnHand:
      type === 'inventory' && r.quantityOnHand !== null && r.quantityOnHand !== undefined
        ? Number(r.quantityOnHand)
        : null,
    reorderPoint: r.reorderPoint === null || r.reorderPoint === undefined ? null : Number(r.reorderPoint),
  };
}

/** Body for POST/PUT /api/items. Sales/purchase fields are sent only when that side is on (the DTO validates them then). */
export function itemBody(input: ItemInput): Record<string, unknown> {
  const inventory = input.type === 'inventory';
  const body: Record<string, unknown> = {
    name: input.name.trim(),
    type: input.type,
    code: input.sku.trim(),
    sellable: input.sellable,
    purchasable: input.purchasable,
  };
  if (input.sellable) {
    body.sellPrice = input.salesPrice === null ? null : centsToNumber(input.salesPrice);
    body.sellAccountId = input.incomeAccountId ? Number(input.incomeAccountId) : null;
    body.sellDescription = input.salesDescription.trim();
    body.sellTaxRateId = input.salesTaxRateId ? Number(input.salesTaxRateId) : null;
  }
  if (input.purchasable) {
    body.costPrice = input.cost === null ? null : centsToNumber(input.cost);
    body.costAccountId = input.expenseAccountId ? Number(input.expenseAccountId) : null;
    body.purchaseDescription = input.purchaseDescription.trim();
  }
  if (inventory) {
    body.inventoryAccountId = input.inventoryAccountId ? Number(input.inventoryAccountId) : null;
    body.reorderPoint = input.reorderPoint ?? undefined;
  }
  return body;
}

async function fetchItemRows(inactive: boolean): Promise<RawItemRow[]> {
  const res = await request<{ data: RawItemRow[] }>('GET', '/api/items', {
    query: { page: 1, page_size: LIST_LIMIT, ...(inactive ? { inactive_mode: true } : {}) },
  });
  return res.data ?? [];
}

/** Every item, active and inactive, sorted by name. */
export async function listItems(): Promise<Item[]> {
  const [active, inactive] = await Promise.all([fetchItemRows(false), fetchItemRows(true)]);
  const byId = new Map<string, Item>();
  for (const r of [...active, ...inactive]) byId.set(String(r.id), mapItemRow(r));
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveItem(itemId: string | null, input: ItemInput): Promise<{ id: string }> {
  const body = itemBody(input);
  const saved = itemId
    ? await request<{ id: number }>('PUT', '/api/items/{id}', { path: { id: itemId }, body })
    : await request<{ id: number }>('POST', '/api/items', { body });
  return { id: String(saved.id ?? itemId) };
}

export async function setItemActive(itemId: string, active: boolean): Promise<void> {
  await request('PATCH', active ? '/api/items/{id}/activate' : '/api/items/{id}/inactivate', {
    path: { id: itemId },
  });
}
