/**
 * M8 P8 inventory qty adjustments (design/m8-p8-inventory-styles.md, G19). New adjustments post through the
 * Evenbooks endpoint `POST /api/ob/inventory-adjustments` (several lines in one transaction, one engine adjustment
 * per line); reading, listing and voiding use the upstream `/api/inventory-adjustments` routes and A1 `/api/voids`.
 * There is no edit or delete: a correction is a void and a new adjustment.
 */
import { queryOptions } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { camelize, centsToNumber, str, toCents } from '@/lib/api/normalize';
import type { Cents } from '@/lib/money';
import { request } from './engine/http';
import { isSampleData } from './source';

export interface InventoryAdjustmentLineInput {
  itemId: string;
  /** Whole number, not zero: positive adds stock, negative removes it. */
  quantityChange: number;
  /** Increases only: cost per unit in cents; null = the product's purchase cost. */
  unitCost: Cents | null;
}

export interface InventoryAdjustmentInput {
  date: string;
  referenceNo: string;
  adjustmentAccountId: string;
  memo: string;
  lines: InventoryAdjustmentLineInput[];
}

export type AdjustmentStatus = 'posted' | 'voided' | 'draft';

/** One saved engine adjustment (one product). */
export interface InventoryAdjustment {
  id: string;
  date: string;
  referenceNo: string;
  type: 'increment' | 'decrement';
  adjustmentAccountId: string;
  adjustmentAccountName: string;
  memo: string;
  itemId: string;
  itemName: string;
  /** Signed: negative for a decrease. A voided adjustment reads 0 (the engine zeroes it). */
  quantityChange: number;
  /** Cents per unit. */
  unitCost: Cents;
  /** Cents; quantity × unit cost. 0 for a decrease (posted at average cost by the engine's cost job). */
  value: Cents;
  status: AdjustmentStatus;
}

export interface AdjustmentsSource {
  list(): Promise<InventoryAdjustment[]>;
  get(id: string): Promise<InventoryAdjustment>;
  create(input: InventoryAdjustmentInput, idempotencyKey: string): Promise<{ ids: string[] }>;
  void(id: string): Promise<void>;
}

type Id = number | string;
export interface RawAdjustment {
  id: Id;
  date: string;
  type: string;
  adjustmentAccountId: Id;
  adjustmentAccount?: { id: Id; name?: string | null } | null;
  reason?: string | null;
  referenceNo?: string | null;
  publishedAt?: string | null;
  entries?: {
    id?: Id;
    itemId: Id;
    quantity?: number | string | null;
    cost?: number | string | null;
    value?: number | string | null;
    item?: { id: Id; name?: string | null } | null;
  }[];
}

/** POST ob/inventory-adjustments body (snake_case, as the engine documents it); blanks are left out. */
export function adjustmentBody(input: InventoryAdjustmentInput): Record<string, unknown> {
  return {
    date: input.date,
    ...(input.referenceNo ? { reference_no: input.referenceNo } : {}),
    adjustment_account_id: Number(input.adjustmentAccountId),
    ...(input.memo ? { memo: input.memo } : {}),
    lines: input.lines.map((l) => ({
      item_id: Number(l.itemId),
      quantity_change: l.quantityChange,
      ...(l.quantityChange > 0 && l.unitCost !== null ? { unit_cost: centsToNumber(l.unitCost) } : {}),
    })),
  };
}

export function mapAdjustment(r: RawAdjustment, voided: boolean): InventoryAdjustment {
  const e = r.entries?.[0];
  const qty = Number(e?.quantity ?? 0) || 0;
  const type = r.type === 'decrement' ? 'decrement' : 'increment';
  return {
    id: String(r.id),
    date: String(r.date ?? '').slice(0, 10),
    referenceNo: str(r.referenceNo) ?? '',
    type,
    adjustmentAccountId: String(r.adjustmentAccountId),
    adjustmentAccountName: str(r.adjustmentAccount?.name) ?? '',
    memo: str(r.reason) ?? '',
    itemId: e ? String(e.itemId) : '',
    itemName: str(e?.item?.name) ?? '',
    quantityChange: type === 'decrement' ? -qty : qty,
    unitCost: toCents(e?.cost ?? 0),
    // The engine stores no value on the entry: an increase is qty × cost; a decrease is valued later at average
    // cost by the cost job (0 here; the screens say "Average cost").
    value: toCents(e?.value ?? 0) || qty * toCents(e?.cost ?? 0),
    status: voided ? 'voided' : r.publishedAt === null ? 'draft' : 'posted',
  };
}

export interface BelowZeroLine {
  itemId: string;
  quantityOnHand: number;
  quantityChange: number;
  /** Backdated decrease: what can leave stock on `date` without a later day going below zero. */
  quantityAvailable?: number;
  date?: string;
}

/** The lines the engine refused with 422 INVENTORY_QTY_BELOW_ZERO (either payload casing); [] otherwise. */
export function belowZeroLines(err: unknown): BelowZeroLine[] {
  if (!(err instanceof ApiError)) return [];
  const raw = err.payloads.INVENTORY_QTY_BELOW_ZERO;
  if (!Array.isArray(raw)) return [];
  return camelize<
    {
      itemId: Id;
      quantityOnHand: number | string;
      quantityChange: number | string;
      quantityAvailable?: number | string;
      date?: string;
    }[]
  >(raw).map((l) => ({
    itemId: String(l.itemId),
    quantityOnHand: Number(l.quantityOnHand),
    quantityChange: Number(l.quantityChange),
    ...(l.quantityAvailable !== undefined ? { quantityAvailable: Number(l.quantityAvailable) } : {}),
    ...(l.date ? { date: String(l.date) } : {}),
  }));
}

async function voidedIds(ids?: string[]): Promise<Set<string>> {
  const res = await request<{ data?: { documentId: Id }[] }>('GET', '/api/voids', {
    query: { document_type: 'InventoryAdjustment', ids: ids?.join(',') },
  });
  return new Set((res.data ?? []).map((v) => String(v.documentId)));
}

const byNewest = (a: InventoryAdjustment, b: InventoryAdjustment) =>
  b.date.localeCompare(a.date) || Number(b.id) - Number(a.id);

export const engineAdjustments: AdjustmentsSource = {
  async list() {
    const res = await request<{ data?: RawAdjustment[] }>('GET', '/api/inventory-adjustments', {
      query: { page: 1, page_size: 1000 },
    });
    const rows = res.data ?? [];
    const voided = rows.length ? await voidedIds() : new Set<string>();
    return rows.map((r) => mapAdjustment(r, voided.has(String(r.id)))).sort(byNewest);
  },
  async get(id) {
    const [raw, voided] = await Promise.all([
      request<RawAdjustment & { data?: RawAdjustment }>('GET', '/api/inventory-adjustments/{id}', {
        path: { id },
      }),
      voidedIds([id]),
    ]);
    return mapAdjustment(raw.data ?? raw, voided.has(id));
  },
  async create(input, idempotencyKey) {
    const res = await request<{ ids?: Id[] }>('POST', '/api/ob/inventory-adjustments', {
      body: adjustmentBody(input),
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    return { ids: (res.ids ?? []).map(String) };
  },
  async void(id) {
    await request('POST', '/api/inventory-adjustments/{id}/void', { path: { id }, body: {} });
  },
};

// --- Sample sessions: an in-memory store (lost on reload) -----------------------------------------------------

const sampleStore: InventoryAdjustment[] = [];
let sampleSeq = 0;

export const sampleAdjustments: AdjustmentsSource = {
  async list() {
    return [...sampleStore].sort(byNewest);
  },
  async get(id) {
    const a = sampleStore.find((x) => x.id === id);
    if (!a) throw new ApiError('This adjustment was not found.', 404);
    return { ...a };
  },
  async create(input) {
    const ids = input.lines.map((l) => {
      const id = `s${++sampleSeq}`;
      const cost = l.unitCost ?? 0;
      sampleStore.push({
        id,
        date: input.date,
        referenceNo: input.referenceNo,
        type: l.quantityChange < 0 ? 'decrement' : 'increment',
        adjustmentAccountId: input.adjustmentAccountId,
        adjustmentAccountName: '',
        memo: input.memo,
        itemId: l.itemId,
        itemName: '',
        quantityChange: l.quantityChange,
        unitCost: cost,
        value: Math.abs(l.quantityChange) * cost,
        status: 'posted',
      });
      return id;
    });
    return { ids };
  },
  async void(id) {
    const a = sampleStore.find((x) => x.id === id);
    if (a) Object.assign(a, { status: 'voided', quantityChange: 0, unitCost: 0, value: 0 });
  },
};

export function iads(): AdjustmentsSource {
  return isSampleData() ? sampleAdjustments : engineAdjustments;
}

/** Keys an adjustment save or void refreshes: the adjustments, products (qty on hand) and account balances. */
export const ADJUSTMENT_KEYS = [['inventory-adjustments'], ['items'], ['accounts']] as const;

export const adjustmentQueries = {
  list: () =>
    queryOptions({
      queryKey: ['inventory-adjustments', 'list', isSampleData()],
      queryFn: () => iads().list(),
    }),
  one: (id: string) =>
    queryOptions({
      queryKey: ['inventory-adjustments', 'one', id, isSampleData()],
      queryFn: () => iads().get(id),
    }),
};
