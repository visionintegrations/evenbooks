import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Item } from '@/modules/Items/models/Item';
import { Account } from '@/modules/Accounts/models/Account.model';
import { InventoryTransaction } from '@/modules/InventoryCost/models/InventoryTransaction';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { CreateQuickInventoryAdjustmentService } from '@/modules/InventoryAdjutments/commands/CreateQuickInventoryAdjustment.service';
import { CreateQuickInventoryAdjustmentDto } from '@/modules/InventoryAdjutments/dtos/CreateQuickInventoryAdjustment.dto';
import { ObCreateInventoryAdjustmentDto } from './dtos/ObInventoryAdjustment.dto';
import {
  adjustmentDay,
  markClosingDateChecked,
} from './InventoryAdjustmentClosingDate.subscriber';

export const MAX_ADJUSTMENT_LINES = 100;
export const DEFAULT_ADJUSTMENT_REASON = 'Quantity adjustment';
/** Largest |change in quantity| on one line. */
export const MAX_QUANTITY_CHANGE = 1_000_000;

interface StockMove {
  itemId?: number;
  date: string | Date;
  direction: string;
  quantity: number | string;
}

const day = (d: string | Date) => moment(d).format('YYYY-MM-DD');

/**
 * The quantity that can leave stock on `date` without any day from then on going below zero: the lowest
 * end-of-day balance from `date` onwards (moves on `date` itself count before the adjustment). 0 when the
 * item had no stock by `date`. A backdated decrease lowers every later balance, so this, not today's
 * quantity on hand, is what it must fit in.
 */
export function availableFromDate(moves: StockMove[], date: string): number {
  const byDay = new Map<string, number>();
  for (const m of moves) {
    const q = Number(m.quantity) || 0;
    const signed = m.direction === 'IN' ? q : m.direction === 'OUT' ? -q : 0;
    const d = day(m.date);
    byDay.set(d, (byDay.get(d) ?? 0) + signed);
  }
  let running = 0;
  let atDate = 0;
  let laterMin = Infinity;
  for (const d of [...byDay.keys()].sort()) {
    running += byDay.get(d);
    if (d <= date) atDate = running;
    else laterMin = Math.min(laterMin, running);
  }
  return Math.min(atDate, laterMin);
}

/** The only date form accepted (no time, no offset). */
const PLAIN_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Quantities are whole units (the engine's quantity columns are integers). */
const INTEGER_RE = /^-?\d+$/;
/** Unit cost: a positive amount with at most two decimals. */
const MONEY_RE = /^\d+(\.\d{1,2})?$/;

interface PlannedLine {
  itemId: number;
  change: number;
  unitCost: number | null;
}

const bad = (type: string, message: string, payload?: unknown) =>
  new ServiceError(type, message, payload, HttpStatus.BAD_REQUEST);

/**
 * Evenbooks M8 P8: QuickBooks-style multi-line inventory quantity adjustment
 * (design/m8-p8-inventory-styles.md, engine change 2). One unit of work; per line it calls the upstream quick
 * adjustment service with the shared transaction (`type` from the sign, published), so every upstream
 * validation, event and subscriber runs, and any failing line rolls back every line.
 */
@Injectable()
export class ObInventoryAdjustmentsService {
  constructor(
    private readonly quickAdjustment: CreateQuickInventoryAdjustmentService,
    private readonly uow: UnitOfWork,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    private readonly lockingGuard: TransactionsLockingGuard,
    @Inject(InventoryTransaction.name)
    private readonly inventoryTransactionModel: TenantModelProxy<
      typeof InventoryTransaction
    >,
  ) {}

  public async create(
    dto: ObCreateInventoryAdjustmentDto,
    outerTrx?: Knex.Transaction,
  ): Promise<{ ids: number[] }> {
    const lines = this.planLines(dto);
    // A plain YYYY-MM-DD only (the DTO enforces it too): its stored day (upstream formatDateFields) is itself.
    // It must also be a real day: 2026-02-31 matches the pattern but moment reads it as 'Invalid date'.
    if (
      !PLAIN_DATE_RE.test(String(dto.date ?? '')) ||
      !moment(dto.date, 'YYYY-MM-DD', true).isValid()
    ) {
      throw bad(
        'INVENTORY_ADJUSTMENT_DATE_INVALID',
        'Enter the date as YYYY-MM-DD.',
      );
    }
    const date = adjustmentDay(dto.date);

    return this.uow.withTransaction(async (trx: Knex.Transaction) => {
      // A1 closing date: same guard (and override headers) as the upstream adjustment void and other ob
      // writes. The upstream quick-create guard is commented out, so it is enforced here. Throws; nothing posts.
      await this.lockingGuard.transactionsLockingGuard(
        date,
        TransactionsLockingGroup.Financial,
      );
      const account = await this.accountModel()
        .query(trx)
        .findById(dto.adjustmentAccountId);
      if (!account) {
        throw bad(
          'ADJUSTMENT_ACCOUNT_NOT_FOUND',
          'The inventory adjustment account was not found.',
        );
      }
      // Lock the item rows: the below-zero check must hold against a concurrent sale.
      const items = await this.itemModel()
        .query(trx)
        .whereIn(
          'id',
          lines.map((l) => l.itemId),
        )
        .forUpdate();
      const byId = new Map(items.map((i) => [Number(i.id), i]));

      // Stock history of the decreased items (read after the row lock): a backdated decrease must fit in
      // the stock of its date and of every later day.
      const decreasedIds = lines
        .filter((l) => l.change < 0)
        .map((l) => l.itemId);
      const moves = decreasedIds.length
        ? await this.inventoryTransactionModel()
            .query(trx)
            .whereIn('itemId', decreasedIds)
            .select('itemId', 'date', 'direction', 'quantity')
        : [];

      const belowZero = [];
      for (const line of lines) {
        const item = byId.get(line.itemId);
        if (!item) {
          throw bad('ITEM_NOT_FOUND', `Product ${line.itemId} was not found.`, {
            item_id: line.itemId,
          });
        }
        if (item.type !== 'inventory') {
          throw bad(
            'ITEM_SHOULD_BE_INVENTORY_TYPE',
            `${item.name} is not an inventory product.`,
            { item_id: line.itemId },
          );
        }
        const onHand = Number(item.quantityOnHand) || 0;
        if (line.change < 0) {
          const available = Math.min(
            onHand,
            availableFromDate(
              moves.filter((m) => Number(m.itemId) === line.itemId),
              date,
            ),
          );
          if (available + line.change < 0) {
            belowZero.push({
              item_id: line.itemId,
              quantity_on_hand: onHand,
              quantity_change: line.change,
              quantity_available: available,
              date,
            });
          }
        }
        if (line.change > 0 && line.unitCost === null) {
          const cost = Number(item.costPrice) || 0;
          if (!(cost > 0)) {
            throw bad(
              'INVENTORY_ADJUSTMENT_COST_REQUIRED',
              `Enter a unit cost for ${item.name}: an increase needs a cost.`,
              { item_id: line.itemId },
            );
          }
          line.unitCost = cost;
        }
      }
      if (belowZero.length) {
        throw new ServiceError(
          'INVENTORY_QTY_BELOW_ZERO',
          'The adjustment would make quantity on hand go below zero.',
          belowZero,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      const ids: number[] = [];
      for (const line of lines) {
        const quickDto = {
          date: dto.date,
          type: line.change > 0 ? 'increment' : 'decrement',
          adjustmentAccountId: dto.adjustmentAccountId,
          reason: dto.memo?.trim() || DEFAULT_ADJUSTMENT_REASON,
          referenceNo: dto.referenceNo ?? undefined,
          itemId: line.itemId,
          quantity: Math.abs(line.change),
          ...(line.change > 0 ? { cost: line.unitCost } : {}),
          publish: true,
          branchId: dto.branchId ?? undefined,
          warehouseId: dto.warehouseId ?? undefined,
        } as unknown as CreateQuickInventoryAdjustmentDto;
        // Checked once above for the form; the onQuickCreating guard skips this line.
        const created = await this.quickAdjustment.createQuickAdjustment(
          markClosingDateChecked(quickDto),
          trx,
        );
        ids.push(created.id);
      }
      return { ids };
    }, outerTrx);
  }

  /** Validates the lines (shape only; item rules need the locked rows). */
  private planLines(dto: ObCreateInventoryAdjustmentDto): PlannedLine[] {
    const lines = dto.lines ?? [];
    if (!lines.length) {
      throw bad(
        'INVENTORY_ADJUSTMENT_LINES_REQUIRED',
        'Add at least one product.',
      );
    }
    if (lines.length > MAX_ADJUSTMENT_LINES) {
      throw bad(
        'INVENTORY_ADJUSTMENT_TOO_MANY_LINES',
        `An adjustment can have at most ${MAX_ADJUSTMENT_LINES} lines.`,
      );
    }
    const seen = new Set<number>();
    return lines.map((line, i) => {
      const itemId = Number(line.itemId);
      if (seen.has(itemId)) {
        throw bad(
          'INVENTORY_ADJUSTMENT_DUPLICATE_ITEM',
          'A product can appear on one line only.',
          { index: i, item_id: itemId },
        );
      }
      seen.add(itemId);
      const raw = String(line.quantityChange ?? '').trim();
      const change = INTEGER_RE.test(raw) ? Number(raw) : NaN;
      if (
        !Number.isSafeInteger(change) ||
        change === 0 ||
        Math.abs(change) > MAX_QUANTITY_CHANGE
      ) {
        throw bad(
          'INVENTORY_ADJUSTMENT_QTY_INVALID',
          'Change in quantity must be a whole number other than zero, at most 1,000,000 either way.',
          { index: i, item_id: itemId },
        );
      }
      let unitCost: number | null = null;
      if (line.unitCost !== undefined && line.unitCost !== null) {
        const rawCost = String(line.unitCost).trim();
        if (!MONEY_RE.test(rawCost)) {
          throw bad(
            'INVENTORY_ADJUSTMENT_COST_INVALID',
            'Unit cost must be an amount with at most two decimals.',
            { index: i, item_id: itemId },
          );
        }
        unitCost = Number(rawCost);
        if (change > 0 && !(unitCost > 0)) {
          throw bad(
            'INVENTORY_ADJUSTMENT_COST_REQUIRED',
            'An increase needs a unit cost above zero.',
            { index: i, item_id: itemId },
          );
        }
      }
      return { itemId, change, unitCost };
    });
  }
}
