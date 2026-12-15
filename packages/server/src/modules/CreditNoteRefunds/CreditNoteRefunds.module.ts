import { forwardRef, Module } from '@nestjs/common';
import { CreateRefundCreditNoteService } from './commands/CreateRefundCreditNote.service';
import { DeleteRefundCreditNoteService } from './commands/DeleteRefundCreditNote.service';
import { RefundCreditNoteService } from './commands/RefundCreditNote.service';
import { RefundSyncCreditNoteBalanceService } from './commands/RefundSyncCreditNoteBalance';
import { CreditNotesRefundsApplication } from './CreditNotesRefundsApplication.service';
import { CreditNoteRefundsController } from './CreditNoteRefunds.controller';
import { CreditNotesModule } from '../CreditNotes/CreditNotes.module';
import { GetCreditNoteRefundsService } from './queries/GetCreditNoteRefunds.service';
import { GetRefundCreditNoteTransaction } from './queries/GetRefundCreditNoteTransaction.service';
import { RefundCreditNoteGLEntries } from './commands/RefundCreditNoteGLEntries';
import { RefundCreditNoteGLEntriesSubscriber } from '../CreditNotes/subscribers/RefundCreditNoteGLEntriesSubscriber';
import { LedgerModule } from '../Ledger/Ledger.module';
import { AccountsModule } from '../Accounts/Accounts.module';
import { TenancyModule } from '../Tenancy/Tenancy.module';

@Module({
  imports: [
    forwardRef(() => CreditNotesModule),
    LedgerModule,
    AccountsModule,
    // Evenbooks M8-FX fx-3b: the home currency for the refund's A/R.
    TenancyModule,
  ],
  providers: [
    CreateRefundCreditNoteService,
    DeleteRefundCreditNoteService,
    RefundCreditNoteService,
    RefundSyncCreditNoteBalanceService,
    CreditNotesRefundsApplication,
    GetCreditNoteRefundsService,
    GetRefundCreditNoteTransaction,
    RefundCreditNoteGLEntries,
    RefundCreditNoteGLEntriesSubscriber,
  ],
  // Evenbooks P4b: refund receipts create the refund inside their own transaction.
  exports: [RefundSyncCreditNoteBalanceService, CreateRefundCreditNoteService],
  controllers: [CreditNoteRefundsController],
})
export class CreditNoteRefundsModule {}
