/**
 * Evenbooks M8 P9b (G22): bad-debt write-off rules on top of the engine's
 * POST /sale-invoices/:id/writeoff and /cancel-writeoff.
 */
import { Module } from '@nestjs/common';
import { WriteoffGuardSubscriber } from './WriteoffGuard.subscriber';

@Module({
  providers: [WriteoffGuardSubscriber],
})
export class ObBadDebtModule {}
