import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  OB_RECURRING_PREPARING,
  ObRecurringPreparingPayload,
} from '../RecurringTransactions/RecurringTransactions.types';
import { PrimaryDimensionsService } from './PrimaryDimensions.service';

/** Recurring types whose engine document is checked by the warehouse validators. */
export const WAREHOUSE_TXN_TYPES = new Set([
  'invoice',
  'sales_receipt',
  'estimate',
  'credit_memo',
  'bill',
  'vendor_credit',
]);

/**
 * B4 recurring runs: the template's stored payload reaches the engine's create command without the web
 * app's branch/warehouse helper, so the primary branch/warehouse is filled here before the create.
 */
@Injectable()
export class PrimaryDimensionsSubscriber {
  constructor(private readonly dimensions: PrimaryDimensionsService) {}

  @OnEvent(OB_RECURRING_PREPARING, { suppressErrors: false })
  async fillRecurringDocument({ txnType, dto }: ObRecurringPreparingPayload) {
    await this.dimensions.fillDocument(dto, {
      warehouse: WAREHOUSE_TXN_TYPES.has(txnType),
    });
  }
}
