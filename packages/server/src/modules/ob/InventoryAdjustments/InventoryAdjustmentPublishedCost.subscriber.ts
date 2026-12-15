import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as moment from 'moment';
import { uniq } from 'lodash';
import { events } from '@/common/events/events';
import { runAfterTransaction } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { InventoryComputeCostService } from '@/modules/InventoryCost/commands/InventoryComputeCost.service';
import { IInventoryAdjustmentEventPublishedPayload } from '@/modules/InventoryAdjutments/types/InventoryAdjustments.types';

/**
 * Evenbooks M8 P8: a draft adjustment's inventory transactions (and cost lots) are written when the draft is
 * created, and the cost job runs then; the decrease cost GL (InventoryAdjustmentCostGLEntries) skips drafts.
 * Publishing later (upstream `PUT /inventory-adjustments/:id/publish`) writes no inventory transaction, so no
 * cost job would run and the decrease would stay off the GL. This reschedules the item cost job from the
 * adjustment date (the same call upstream makes after a create) once the publish commits.
 */
@Injectable()
export class InventoryAdjustmentPublishedCostSubscriber {
  private readonly logger = new Logger(
    InventoryAdjustmentPublishedCostSubscriber.name,
  );

  constructor(private readonly computeCost: InventoryComputeCostService) {}

  @OnEvent(events.inventoryAdjustment.onPublished)
  async onPublished({
    inventoryAdjustment,
    trx,
  }: IInventoryAdjustmentEventPublishedPayload) {
    const itemIds = uniq(
      (inventoryAdjustment?.entries ?? []).map((e) => Number(e.itemId)),
    ).filter(Boolean);
    if (!itemIds.length) return;
    const startingDate = moment(inventoryAdjustment.date).format('YYYY-MM-DD');

    runAfterTransaction(trx, async () => {
      for (const itemId of itemIds) {
        try {
          await this.computeCost.scheduleComputeItemCost(itemId, startingDate);
        } catch (e) {
          this.logger.error(
            `Could not schedule the cost job of item ${itemId} after publishing inventory adjustment ${inventoryAdjustment.id}`,
            e as Error,
          );
        }
      }
    });
  }
}
