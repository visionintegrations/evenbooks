import { IAllocatedLandedCostCreatedPayload } from '../types/BillLandedCosts.types';
import { OnEvent } from '@nestjs/event-emitter';
import { Injectable } from '@nestjs/common';
import { billLandedCostEvents } from '../BillLandedCosts.events';
import { LandedCostGLEntriesService } from './LandedCostGLEntries.service';

@Injectable()
export class LandedCostGLEntriesSubscriber {
  constructor(
    private readonly landedCostGLEntries: LandedCostGLEntriesService,
  ) {}

  /**
   * Writes GL entries once landed cost transaction created.
   * @param {IAllocatedLandedCostCreatedPayload} payload -
   */
  @OnEvent(billLandedCostEvents.onCreated, { suppressErrors: false })
  async writeGLEntriesOnceLandedCostCreated({
    billLandedCost,
    trx,
  }: IAllocatedLandedCostCreatedPayload) {
    await this.landedCostGLEntries.createLandedCostGLEntries(
      billLandedCost.id,
      trx,
    );
  }

  // Evenbooks C1u: removing an allocation reverses its ledger rows instead of deleting them
  // (ob/Void/UndoActionReversal.subscriber.ts).
}
