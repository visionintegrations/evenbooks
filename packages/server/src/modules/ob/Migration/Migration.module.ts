import { ObBillApprovalsModule } from '../BillApprovals/BillApprovals.module';
import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { AccountsModule } from '@/modules/Accounts/Accounts.module';
import { CustomersModule } from '@/modules/Customers/Customers.module';
import { VendorsModule } from '@/modules/Vendors/Vendors.module';
import { ItemsModule } from '@/modules/Items/Items.module';
import { SaleInvoicesModule } from '@/modules/SaleInvoices/SaleInvoices.module';
import { BillsModule } from '@/modules/Bills/Bills.module';
import { ManualJournalsModule } from '@/modules/ManualJournals/ManualJournals.module';
import { ObIntegrationsModule } from '../Integrations/Integrations.module';
import { ObCustomersModule } from '../Customers/ObCustomers.module';
import { QboImportService } from './QboImport.service';
import { OpeningBalancesService } from './OpeningBalances.service';
import { QboTxnImportService } from './QboTxnImport.service';
import { QboListImportService } from './QboListImport.service';
import { ObMigrationController } from './Migration.controller';

/**
 * Evenbooks M1 (CSV fallback) + M2: QuickBooks Online CSV/Excel import and the opening-balance wizard.
 * See docs/evenbooks/design/m1-csv-import.md.
 */
@Module({
  imports: [
    TenancyModule,
    AccountsModule,
    CustomersModule,
    VendorsModule,
    ItemsModule,
    SaleInvoicesModule,
    BillsModule,
    ManualJournalsModule,
    ObIntegrationsModule,
    ObCustomersModule,
    // Evenbooks M7.4b: imported bills go through bill approval (or its narrow import bypass).
    ObBillApprovalsModule,
  ],
  controllers: [ObMigrationController],
  // Evenbooks G38: transaction imports resolve the engine services with ModuleRef (strict: false).
  providers: [
    QboImportService,
    OpeningBalancesService,
    QboTxnImportService,
    QboListImportService,
  ],
})
export class ObMigrationModule {}
