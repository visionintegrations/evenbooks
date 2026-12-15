import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { BranchesModule } from '@/modules/Branches/Branches.module';
import { WarehousesModule } from '@/modules/Warehouses/Warehouses.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { InventoryCostModule } from '@/modules/InventoryCost/InventoryCost.module';
import { InventoryAdjustmentsModule } from '@/modules/InventoryAdjutments/InventoryAdjustments.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { CreateQuickInventoryAdjustmentService } from '@/modules/InventoryAdjutments/commands/CreateQuickInventoryAdjustment.service';
import { ObInventoryAdjustmentsController } from './ObInventoryAdjustments.controller';
import { ObInventoryAdjustmentsService } from './ObInventoryAdjustments.service';
import { InventoryAdjustmentCostGLEntries } from './InventoryAdjustmentCostGLEntries.service';
import { InventoryAdjustmentPublishedCostSubscriber } from './InventoryAdjustmentPublishedCost.subscriber';
import { InventoryAdjustmentClosingDateSubscriber } from './InventoryAdjustmentClosingDate.subscriber';

/**
 * Evenbooks M8 P8: inventory adjustment decreases post to the GL, and a multi-line create endpoint.
 * See docs/evenbooks/design/m8-p8-inventory-styles.md.
 *
 * The upstream module does not export CreateQuickInventoryAdjustmentService, so it is provided here again
 * (stateless; its dependencies come from the imported modules) instead of editing the upstream module.
 */
@Module({
  imports: [
    TenancyModule,
    BranchesModule,
    WarehousesModule,
    LedgerModule,
    InventoryCostModule,
    InventoryAdjustmentsModule,
    SettingsModule,
  ],
  controllers: [ObInventoryAdjustmentsController],
  providers: [
    CreateQuickInventoryAdjustmentService,
    ObInventoryAdjustmentsService,
    InventoryAdjustmentCostGLEntries,
    InventoryAdjustmentPublishedCostSubscriber,
    InventoryAdjustmentClosingDateSubscriber,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
})
export class ObInventoryAdjustmentsModule {}
