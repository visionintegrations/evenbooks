import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  OB_RECURRING_PREPARING,
  ObRecurringPreparingPayload,
} from '../RecurringTransactions/RecurringTransactions.types';
import { FxRequestCheckService } from './FxRequestCheck.service';

/** Evenbooks M8-FX: rates for recurring runs (see FxRequestCheckService.prepareRecurring). */
@Injectable()
export class FxRecurringSubscriber {
  constructor(private readonly check: FxRequestCheckService) {}

  @OnEvent(OB_RECURRING_PREPARING, { suppressErrors: false })
  async onPreparing({ txnType, dto }: ObRecurringPreparingPayload) {
    await this.check.prepareRecurring(txnType, dto);
  }
}
