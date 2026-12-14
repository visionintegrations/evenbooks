/**
 * Evenbooks (B4): fiscal year and year-end close. Global so the engine's BalanceSheetRepository (another module)
 * can inject the year-end hook.
 */
import { Global, Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { YearEndController } from './YearEnd.controller';
import { YearEndService } from './YearEnd.service';
import { YearEndLedgerHookService } from './YearEndLedgerHook.service';
import { BALANCE_SHEET_YEAR_END_HOOK } from './YearEndLedger';

@Global()
@Module({
  imports: [TenancyModule, AuditLogsModule],
  controllers: [YearEndController],
  providers: [
    YearEndService,
    YearEndLedgerHookService,
    {
      provide: BALANCE_SHEET_YEAR_END_HOOK,
      useExisting: YearEndLedgerHookService,
    },
    AuthorizationGuard,
    PermissionGuard,
  ],
  exports: [BALANCE_SHEET_YEAR_END_HOOK],
})
export class ObYearEndModule {}
