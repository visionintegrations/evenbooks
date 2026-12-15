import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';

/**
 * Evenbooks M8 P8: GL rows for inventory adjustment DECREASES (design/m8-p8-inventory-styles.md, engine change 1).
 *
 * Upstream writes the OUT inventory transaction of a decrement adjustment and the cost job computes its average
 * cost into `inventory_cost_lot_tracker`, but nothing ever posts that cost, so Inventory Asset never moves. Each
 * OUT lot of a posted, not voided adjustment becomes: Dr adjustment account `cost` / Cr item Inventory Asset `cost`.
 *
 * The rows are `costable`: the engine's cost job deletes every costable row from its starting date before the
 * write event (InventoryCostGLStorage), so reruns never double-post, and the A1 void reverses them on the original
 * date while keeping the reversal costable. `basis` stays null so both accrual and cash reports carry them.
 */

export interface AdjustmentCostLot {
  date: string | Date;
  direction: string;
  itemId: number;
  cost: number | string;
  transactionId: number;
  transactionType: string;
  costAccountId?: number | null;
  createdAt?: string | Date;
  item?: { inventoryAccountId: number } | null;
}

export interface AdjustmentCostHeader {
  id: number;
  referenceNo?: string | null;
  adjustmentAccountId: number;
  branchId?: number | null;
  userId?: number | null;
  publishedAt?: string | Date | null;
}

export interface AdjustmentCostContext {
  adjustments: Map<number, AdjustmentCostHeader>;
  voidedIds: Set<number>;
  /** accountId -> 'debit' | 'credit' (Account.accountNormal). */
  accountNormals: Map<number, string>;
  baseCurrency: string;
  /** Called for a postable lot that cannot post (e.g. its item has no inventory account). */
  onSkip?: (lot: AdjustmentCostLot, reason: string) => void;
}

export const ADJUSTMENT_TRANSACTION_TYPE = 'InventoryAdjustment';
/** Same group as the invoice/receipt COGS rows. */
export const ADJUSTMENT_COST_INDEX_GROUP = 20;

/** Rounds to the 3-decimal precision of the GL columns. */
const toAmount = (v: unknown): number =>
  Math.round((Number(v) || 0) * 1000) / 1000;

/** The lots that must post: OUT lots of posted, not voided adjustments, with a cost. */
export function isPostableAdjustmentLot(
  lot: AdjustmentCostLot,
  ctx: Pick<AdjustmentCostContext, 'adjustments' | 'voidedIds'>,
): boolean {
  if (lot.transactionType !== ADJUSTMENT_TRANSACTION_TYPE) return false;
  if (lot.direction !== 'OUT') return false;
  if (!(toAmount(lot.cost) > 0)) return false;
  const header = ctx.adjustments.get(Number(lot.transactionId));
  if (!header || !header.publishedAt) return false;
  return !ctx.voidedIds.has(Number(lot.transactionId));
}

export function buildAdjustmentCostEntries(
  lots: AdjustmentCostLot[],
  ctx: AdjustmentCostContext,
): ILedgerEntry[] {
  let index = 0;
  const entries: ILedgerEntry[] = [];

  for (const lot of lots) {
    if (!isPostableAdjustmentLot(lot, ctx)) continue;
    const header = ctx.adjustments.get(Number(lot.transactionId));
    const cost = toAmount(lot.cost);
    const costAccountId = lot.costAccountId || header.adjustmentAccountId;
    const inventoryAccountId = lot.item?.inventoryAccountId;
    if (!inventoryAccountId) {
      ctx.onSkip?.(lot, 'item has no inventory account');
      continue;
    }

    const common = {
      currencyCode: ctx.baseCurrency,
      exchangeRate: 1,
      transactionType: ADJUSTMENT_TRANSACTION_TYPE,
      transactionId: Number(lot.transactionId),
      referenceNumber: header.referenceNo ?? undefined,
      date: lot.date,
      createdAt: lot.createdAt,
      userId: header.userId ?? undefined,
      branchId: header.branchId ?? undefined,
      itemId: lot.itemId,
      indexGroup: ADJUSTMENT_COST_INDEX_GROUP,
      costable: true,
      basis: null,
    };
    // Dr adjustment account (e.g. Inventory Shrinkage).
    entries.push({
      ...common,
      accountId: costAccountId,
      accountNormal: ctx.accountNormals.get(costAccountId) ?? 'debit',
      debit: cost,
      credit: 0,
      index: ++index,
    } as ILedgerEntry);
    // Cr item Inventory Asset.
    entries.push({
      ...common,
      accountId: inventoryAccountId,
      accountNormal: ctx.accountNormals.get(inventoryAccountId) ?? 'debit',
      debit: 0,
      credit: cost,
      index: ++index,
    } as ILedgerEntry);
  }
  return entries;
}
