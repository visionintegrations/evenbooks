import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { events } from '@/common/events/events';
import { WarehousesItemsQuantitySync } from '@/modules/Warehouses/Integrations/WarehousesItemsQuantitySync';
import { WarehousesItemsQuantitySyncSubscriber } from '@/modules/Warehouses/Integrations/WarehousesItemsQuantitySynSubscriber';
import { WarehousesSettings } from '@/modules/Warehouses/WarehousesSettings';

/**
 * The per-warehouse quantity is saved by listeners of the stock rows. The save
 * only rolls back when their error reaches the emitter.
 */
describe('warehouses items quantity sync', () => {
  it.each([
    ['created', events.inventory.onInventoryTransactionsCreated],
    ['deleted', events.inventory.onInventoryTransactionsDeleted],
  ])('fails the save of %s stock rows when it fails', async (_name, event) => {
    const failure = new Error('The warehouse quantity is not saved.');
    const fail = jest.fn().mockRejectedValue(failure);
    const module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        WarehousesItemsQuantitySyncSubscriber,
        {
          provide: WarehousesItemsQuantitySync,
          useValue: {
            mutateWarehousesItemsQuantityFromTransactions: fail,
            reverseWarehousesItemsQuantityFromTransactions: fail,
          },
        },
        {
          provide: WarehousesSettings,
          useValue: { isMultiWarehousesActive: async () => true },
        },
      ],
    }).compile();
    await module.init();

    await expect(
      module.get(EventEmitter2).emitAsync(event, {
        inventoryTransactions: [],
        oldInventoryTransactions: [],
      }),
    ).rejects.toBe(failure);
    expect(fail).toHaveBeenCalledTimes(1);
    await module.close();
  });
});
