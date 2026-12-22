/**
 * Evenbooks (A1): void for every posting document type, and the block on hard delete of
 * posted documents.
 */
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { InventoryCostModule } from '@/modules/InventoryCost/InventoryCost.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { VoidDocumentService } from './VoidDocument.service';
import { DOCUMENT_VOID_CONTROLLERS, VoidController } from './Void.controller';
import { PostedDocumentGuardInterceptor } from './PostedDocumentGuard.interceptor';
import { VoidedDocumentEditGuardSubscriber } from './VoidedDocumentEditGuard.subscriber';
import { LedgerReversalService } from './LedgerReversal.service';
import { UndoActionReversalSubscriber } from './UndoActionReversal.subscriber';
import { ReconciliationLinksModule } from '@/modules/ob/BankFeed/ReconciliationLinks.module';

@Module({
  imports: [
    RegisterTenancyModel(AccountTransaction),
    LedgerModule,
    InventoryCostModule,
    SettingsModule,
    AuditLogsModule,
    ReconciliationLinksModule,
  ],
  controllers: [VoidController, ...DOCUMENT_VOID_CONTROLLERS],
  providers: [
    VoidDocumentService,
    VoidedDocumentEditGuardSubscriber,
    LedgerReversalService,
    UndoActionReversalSubscriber,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
    AuthorizationGuard,
    { provide: APP_INTERCEPTOR, useClass: PostedDocumentGuardInterceptor },
  ],
  exports: [
    VoidDocumentService,
    VoidedDocumentEditGuardSubscriber,
    LedgerReversalService,
  ],
})
export class ObVoidModule {}
