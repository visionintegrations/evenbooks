/**
 * Evenbooks (A1): closing date with password override. Global so the engine's
 * TransactionsLockingGuard (another module) can inject the override hook.
 */
import { Global, Module } from '@nestjs/common';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { TransactionsLockingService } from '@/modules/TransactionsLocking/commands/CommandTransactionsLockingService';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { ClosingDateService } from './ClosingDate.service';
import { ClosingDateController } from './ClosingDate.controller';
import { CLOSING_DATE_OVERRIDE } from './ClosingDateOverride';

@Global()
@Module({
  imports: [SettingsModule, AuditLogsModule],
  controllers: [ClosingDateController],
  providers: [
    ClosingDateService,
    { provide: CLOSING_DATE_OVERRIDE, useExisting: ClosingDateService },
    TransactionsLockingService,
    TransactionsLockingRepository,
    AuthorizationGuard,
    PermissionGuard,
  ],
  exports: [CLOSING_DATE_OVERRIDE, ClosingDateService],
})
export class ObBooksClosingModule {}
