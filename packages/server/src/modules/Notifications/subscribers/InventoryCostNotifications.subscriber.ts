import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { CreateNotificationService } from '../commands/CreateNotification.service';
import { SocketGateway } from '@/modules/Socket/Socket.gateway';
import {
  IComputeItemCostJobFailedPayload,
  IInventoryCostEntriesWrittenPayload,
} from '@/modules/InventoryCost/types/InventoryCost.types';

@Injectable()
export class InventoryCostNotificationsSubscriber {
  constructor(
    private readonly createNotificationService: CreateNotificationService,
    private readonly socketGateway: SocketGateway,
  ) {}

  /**
   * Notifies the user once the cost entries of the item are written.
   * @param {IInventoryCostEntriesWrittenPayload} payload - Event payload
   */
  @OnEvent(events.inventory.onInventoryCostEntriesWritten)
  async handleCostEntriesWritten(payload: IInventoryCostEntriesWrittenPayload) {
    const { itemId, userId, startingDate } = payload;
    if (!itemId) return;

    await this.notify(userId, {
      title: 'Cost Calculation Complete',
      message: `Item cost calculation has been completed successfully for item #${itemId}.`,
      type: 'success',
      metadata: {
        itemId,
        startingDate,
        event: 'inventory.costCalculationCompleted',
      },
    });
  }

  /**
   * Notifies the user once the cost job has failed for the last time.
   * @param {IComputeItemCostJobFailedPayload} payload - Event payload
   */
  @OnEvent(events.inventory.onComputeItemCostJobFailed)
  async handleCostCalculationFailed(payload: IComputeItemCostJobFailedPayload) {
    const { itemId, userId, startingDate } = payload;

    await this.notify(userId, {
      title: 'Cost Calculation Failed',
      message: `The cost of item #${itemId} could not be calculated. Its cost entries may be out of date.`,
      type: 'error',
      metadata: {
        itemId,
        startingDate,
        event: 'inventory.costCalculationFailed',
      },
    });
  }

  /**
   * Stores the notification and emits it via Socket.IO.
   */
  private async notify(
    userId: number | undefined,
    notice: {
      title: string;
      message: string;
      type: 'success' | 'error';
      metadata: Record<string, any>;
    },
  ) {
    try {
      const notification =
        await this.createNotificationService.createNotification({
          userId: userId ?? null,
          category: 'inventory',
          ...notice,
        });

      this.socketGateway.emitNotification(userId ?? null, notification);
    } catch (error) {
      console.error(
        '[InventoryCostNotificationsSubscriber] Failed to create notification:',
        error,
      );
      // Don't throw - we don't want to break the cost calculation flow
    }
  }
}
