import { Injectable } from '@nestjs/common';
import {
  IInventoryAdjustmentEditedPayload,
  IInventoryAdjustmentEventCreatedPayload,
  IInventoryAdjustmentEventPublishedPayload,
} from '../types/InventoryAdjustments.types';
import { IInventoryAdjustmentEventDeletedPayload } from '../types/InventoryAdjustments.types';
import { InventoryAdjustmentInventoryTransactions } from './InventoryAdjustmentInventoryTransactions';
import { events } from '@/common/events/events';
import { OnEvent } from '@nestjs/event-emitter';

@Injectable()
export class InventoryAdjustmentInventoryTransactionsSubscriber {
  constructor(
    private readonly inventoryTransactions: InventoryAdjustmentInventoryTransactions,
  ) {}

  /**
   * Handles writing inventory transactions once the quick adjustment created
   * as published, or once a draft is published. Evenbooks: a draft has no stock
   * effect. Overriding replaces the rows older versions wrote for a draft.
   * @param {IInventoryAdjustmentEventPublishedPayload} payload
   * @param {IInventoryAdjustmentEventCreatedPayload} payload -
   */
  @OnEvent(events.inventoryAdjustment.onQuickCreated, {
    suppressErrors: false,
  })
  @OnEvent(events.inventoryAdjustment.onPublished, { suppressErrors: false })
  public async handleWriteInventoryTransactionsOncePublished({
    inventoryAdjustment,
    trx,
  }:
    | IInventoryAdjustmentEventPublishedPayload
    | IInventoryAdjustmentEventCreatedPayload) {
    // Can't continue if the inventory adjustment is still a draft.
    if (!inventoryAdjustment.isPublished) return;

    await this.inventoryTransactions.writeInventoryTransactions(
      inventoryAdjustment,
      true,
      trx,
    );
  }

  /**
   * Handles rewriting the inventory transactions once the inventory adjustment
   * edited. Evenbooks: a draft has none, so drop any rows it was given.
   * @param {IInventoryAdjustmentEditedPayload} payload -
   */
  @OnEvent(events.inventoryAdjustment.onEdited, { suppressErrors: false })
  public async handleRewriteInventoryTransactionsOnceEdited({
    inventoryAdjustmentId,
    inventoryAdjustment,
    trx,
  }: IInventoryAdjustmentEditedPayload) {
    if (!inventoryAdjustment.isPublished) {
      await this.inventoryTransactions.revertInventoryTransactions(
        inventoryAdjustmentId,
        trx,
      );
      return;
    }
    await this.inventoryTransactions.writeInventoryTransactions(
      inventoryAdjustment,
      true,
      trx,
    );
  }

  /**
   * Handles reverting invetory transactions once the inventory adjustment deleted.
   * Evenbooks: also for a draft, older versions wrote stock for drafts.
   * @param {IInventoryAdjustmentEventDeletedPayload} payload -
   */
  @OnEvent(events.inventoryAdjustment.onDeleted, { suppressErrors: false })
  public async handleRevertInventoryTransactionsOnceDeleted({
    inventoryAdjustmentId,
    trx,
  }: IInventoryAdjustmentEventDeletedPayload) {
    // Reverts the inventory transactions of adjustment transaction.
    await this.inventoryTransactions.revertInventoryTransactions(
      inventoryAdjustmentId,
      trx,
    );
  }
}
