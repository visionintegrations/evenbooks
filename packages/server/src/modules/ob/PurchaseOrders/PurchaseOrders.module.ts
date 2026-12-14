import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { BillsModule } from '@/modules/Bills/Bills.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { ObPurchaseOrder } from './models/ObPurchaseOrder.model';
import { ObPurchaseOrderLine } from './models/ObPurchaseOrderLine.model';
import { ObPurchaseOrderReceipt } from './models/ObPurchaseOrderReceipt.model';
import { PurchaseOrdersService } from './PurchaseOrders.service';
import { PurchaseOrderReceiptsService } from './PurchaseOrderReceipts.service';
import { PurchaseOrderReceiptsSubscriber } from './PurchaseOrderReceipts.subscriber';
import {
  ObPurchaseOrderBillsController,
  ObPurchaseOrderExpensesController,
  ObPurchaseOrderReportsController,
  ObPurchaseOrdersController,
} from './PurchaseOrders.controller';

const models = [
  RegisterTenancyModel(ObPurchaseOrder),
  RegisterTenancyModel(ObPurchaseOrderLine),
  RegisterTenancyModel(ObPurchaseOrderReceipt),
];

/**
 * Evenbooks M7-3c: purchase orders, received onto bills and expenses (checks).
 * See docs/evenbooks/design/m7-po-1099-mileage.md (M7-3c).
 */
@Module({
  imports: [TenancyModule, BillsModule, AuditLogsModule, ...models],
  controllers: [
    ObPurchaseOrdersController,
    ObPurchaseOrderBillsController,
    ObPurchaseOrderExpensesController,
    ObPurchaseOrderReportsController,
  ],
  providers: [
    PurchaseOrdersService,
    PurchaseOrderReceiptsService,
    PurchaseOrderReceiptsSubscriber,
  ],
  exports: [...models],
})
export class ObPurchaseOrdersModule {}
