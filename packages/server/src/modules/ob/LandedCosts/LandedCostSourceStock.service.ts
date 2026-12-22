import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { InventoryTransaction } from '@/modules/InventoryCost/models/InventoryTransaction';
import { Item } from '@/modules/Items/models/Item';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { exceedsDocumentAmount } from '@/modules/ob/Fx/document-amount';
import { isLandedCostCoveredByStock } from './source-stock';

export const LANDED_COST_EXCEEDS_SOURCE_STOCK_VALUE =
  'LANDED_COST_EXCEEDS_SOURCE_STOCK_VALUE';

/**
 * Evenbooks: a landed cost taken from an inventory item lowers the value of the units still on
 * hand. The cost of the units already sold is in cost of goods sold and can't be moved.
 */
@Injectable()
export class LandedCostSourceStock {
  constructor(
    private readonly tenancyContext: TenancyContext,

    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,

    @Inject(InventoryTransaction.name)
    private readonly inventoryTransactionModel: TenantModelProxy<
      typeof InventoryTransaction
    >,
  ) {}

  /** Locks the item, so two allocations can't take the same stock value. */
  public async lockItem(itemId: number, trx: Knex.Transaction) {
    await this.itemModel()
      .query(trx)
      .findById(itemId)
      .forUpdate()
      .throwIfNotFound();
  }

  /**
   * Refuses the landed cost when its stock rows, already written in this transaction, take
   * more than the source item's remaining stock value.
   */
  public async validate(
    itemId: number,
    landedCostId: number,
    trx: Knex.Transaction,
  ) {
    // Same order as the average cost computation. The locking read also waits for, and then
    // holds off, sales of the item that are being saved.
    const transactions = await this.inventoryTransactionModel()
      .query(trx)
      .where('item_id', itemId)
      .orderBy('date', 'ASC')
      .orderByRaw("FIELD(direction, 'IN', 'OUT')")
      .orderBy('createdAt', 'ASC')
      .forUpdate();
    const { baseCurrency } = await this.tenancyContext.getTenantMetadata();

    const isCovered = isLandedCostCoveredByStock(
      transactions,
      landedCostId,
      (amount, value) => exceedsDocumentAmount(amount, value, baseCurrency),
    );
    if (!isCovered) {
      throw new ServiceError(
        LANDED_COST_EXCEEDS_SOURCE_STOCK_VALUE,
        'The amount is more than the value of the stock left of the item the cost is taken from.',
      );
    }
  }
}
