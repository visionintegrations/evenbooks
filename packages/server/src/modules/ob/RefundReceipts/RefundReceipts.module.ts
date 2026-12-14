import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { CreditNotesModule } from '@/modules/CreditNotes/CreditNotes.module';
import { CreditNoteRefundsModule } from '@/modules/CreditNoteRefunds/CreditNoteRefunds.module';
import { ObVoidModule } from '@/modules/ob/Void/Void.module';
import { RefundAccountGuardSubscriber } from '@/modules/ob/Refunds/RefundAccountGuard.subscriber';
import { RefundReceiptsService } from './RefundReceipts.service';
import { PaymentDetailsService } from './PaymentDetails.service';
import { RefundReceiptGuardSubscriber } from './RefundReceiptGuard.subscriber';
import {
  ObPaymentDetailsController,
  ObRefundReceiptsController,
} from './RefundReceipts.controller';

/**
 * Evenbooks P4b: refund receipts (D2-D4), payment details (D7) and the refund account guard for
 * every refund (D6). See docs/evenbooks/design/p4-credits-paid-at-sale.md.
 */
@Module({
  imports: [
    TenancyModule,
    CreditNotesModule,
    CreditNoteRefundsModule,
    ObVoidModule,
  ],
  controllers: [ObRefundReceiptsController, ObPaymentDetailsController],
  providers: [
    RefundReceiptsService,
    PaymentDetailsService,
    RefundReceiptGuardSubscriber,
    RefundAccountGuardSubscriber,
  ],
  exports: [PaymentDetailsService],
})
export class ObRefundReceiptsModule {}
