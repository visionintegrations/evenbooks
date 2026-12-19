/**
 * Evenbooks (A1): closing date with password override. Global so the engine's
 * TransactionsLockingGuard (another module) can inject the override hook.
 */
import { Global, Module } from '@nestjs/common';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TransactionsLockingPermissionInterceptor } from './TransactionsLockingPermission.interceptor';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { ClosingDateService } from './ClosingDate.service';
import { ClosingDatePasswordLimiter } from './ClosingDatePasswordLimiter';
import { ClosingDateController } from './ClosingDate.controller';
import { CLOSING_DATE_OVERRIDE } from './ClosingDateOverride';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { RefundedCreditClosingDateSubscriber } from './RefundedCreditClosingDate.subscriber';

@Global()
@Module({
  imports: [SettingsModule, AuditLogsModule],
  controllers: [ClosingDateController],
  providers: [
    ClosingDateService,
    ClosingDatePasswordLimiter,
    { provide: CLOSING_DATE_OVERRIDE, useExisting: ClosingDateService },
    {
      provide: APP_INTERCEPTOR,
      useClass: TransactionsLockingPermissionInterceptor,
    },
    TransactionsLockingRepository,
    TransactionsLockingGuard,
    RefundedCreditClosingDateSubscriber,
    AuthorizationGuard,
    PermissionGuard,
  ],
  exports: [CLOSING_DATE_OVERRIDE, ClosingDateService],
})
export class ObBooksClosingModule {}
