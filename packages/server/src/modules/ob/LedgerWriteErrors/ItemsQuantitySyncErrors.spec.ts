import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { events } from '@/common/events/events';
import { ImportAls } from '@/modules/Import/ImportALS';
import { InventoryComputeCostService } from '@/modules/InventoryCost/commands/InventoryComputeCost.service';
import { InventoryItemsQuantitySyncService } from '@/modules/InventoryCost/commands/InventoryItemsQuantitySync.service';
import { InventoryCostSubscriber } from '@/modules/InventoryCost/subscribers/InventoryCost.subscriber';
import { SaleInvoicesCost } from '@/modules/SaleInvoices/SalesInvoicesCost';

/**
 * The quantity on hand is saved by listeners of the stock rows. The save only
 * rolls back when their error reaches the emitter.
 */
describe('items quantity on hand sync', () => {
  it.each([
    ['created', events.inventory.onInventoryTransactionsCreated],
    ['deleted', events.inventory.onInventoryTransactionsDeleted],
  ])('fails the save of %s stock rows when it fails', async (_name, event) => {
    const failure = new Error('The quantity is not saved.');
    const changeItemsQuantity = jest.fn().mockRejectedValue(failure);
    const module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        InventoryCostSubscriber,
        {
          provide: InventoryItemsQuantitySyncService,
          useValue: {
            getItemsQuantityChanges: () => [],
            getReverseItemsQuantityChanges: () => [],
            changeItemsQuantity,
          },
        },
        {
          provide: SaleInvoicesCost,
          useValue: { computeItemsCostByInventoryTransactions: jest.fn() },
        },
        {
          provide: InventoryComputeCostService,
          useValue: { markItemsCostComputeRunning: jest.fn() },
        },
        { provide: ImportAls, useValue: { isImportPreview: false } },
      ],
    }).compile();
    await module.init();

    await expect(
      module.get(EventEmitter2).emitAsync(event, {
        transactionType: 'OpeningItem',
        inventoryTransactions: [],
        oldInventoryTransactions: [],
      }),
    ).rejects.toBe(failure);
    expect(changeItemsQuantity).toHaveBeenCalledTimes(1);
    await module.close();
  });
});
