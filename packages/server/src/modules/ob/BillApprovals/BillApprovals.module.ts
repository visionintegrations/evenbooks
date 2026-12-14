import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { BillsModule } from '@/modules/Bills/Bills.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { PurchasesTransactionLockingGuard } from '@/modules/TransactionsLocking/guards/PurchasesTransactionLockingGuard';
import { ObBillApproval } from './models/ObBillApproval.model';
import { BillApprovalsSettingsService } from './BillApprovalsSettings.service';
import { BillApprovalsService } from './BillApprovals.service';
import { BillApprovalGateSubscriber } from './BillApprovalGate.subscriber';
import { ImportedBillsService } from './ImportedBills.service';
import {
  ObBillApprovalActionsController,
  ObBillApprovalsController,
} from './BillApprovals.controller';

const models = [RegisterTenancyModel(ObBillApproval)];

/**
 * Evenbooks M7.4b: bill approvals (one threshold, one step). See
 * docs/evenbooks/design/m7-bill-approvals.md.
 */
@Module({
  imports: [
    TenancyModule,
    SettingsModule,
    BillsModule,
    AuditLogsModule,
    ...models,
  ],
  controllers: [ObBillApprovalsController, ObBillApprovalActionsController],
  providers: [
    AuthorizationGuard,
    PermissionGuard,
    TransactionsLockingRepository,
    TransactionsLockingGuard,
    PurchasesTransactionLockingGuard,
    BillApprovalsSettingsService,
    BillApprovalsService,
    BillApprovalGateSubscriber,
    ImportedBillsService,
  ],
  exports: [
    BillApprovalsService,
    BillApprovalsSettingsService,
    ImportedBillsService,
    ...models,
  ],
})
export class ObBillApprovalsModule {}
