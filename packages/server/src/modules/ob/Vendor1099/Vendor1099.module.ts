import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { TaxIdCryptoService } from './TaxIdCrypto.service';
import { Vendor1099Reader } from './Vendor1099Reader.service';
import { Vendor1099Service } from './Vendor1099.service';
import {
  Ob1099ReportsController,
  Ob1099SetupController,
  ObVendorTaxProfileController,
} from './Vendor1099.controller';

/**
 * Evenbooks M7-3a: 1099 tracking (vendor flag + encrypted tax ID, account-to-box
 * map, cash-basis summary/detail report and CSV export). Read-only over the
 * books: nothing here posts. See docs/evenbooks/design/m7-po-1099-mileage.md.
 */
@Module({
  imports: [TenancyModule, AuditLogsModule],
  controllers: [
    ObVendorTaxProfileController,
    Ob1099SetupController,
    Ob1099ReportsController,
  ],
  providers: [
    { provide: TaxIdCryptoService, useFactory: () => new TaxIdCryptoService() },
    Vendor1099Reader,
    Vendor1099Service,
  ],
})
export class ObVendor1099Module {}
