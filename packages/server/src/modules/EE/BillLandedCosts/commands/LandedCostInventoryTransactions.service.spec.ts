import { LandedCostInventoryTransactions } from './LandedCostInventoryTransactions.service';

describe('LandedCostInventoryTransactions', () => {
  let inventoryTransactionsService: {
    recordInventoryTransactions: jest.Mock;
    deleteInventoryTransactions: jest.Mock;
  };
  let service: LandedCostInventoryTransactions;

  beforeEach(() => {
    inventoryTransactionsService = {
      recordInventoryTransactions: jest.fn().mockResolvedValue(undefined),
      deleteInventoryTransactions: jest.fn().mockResolvedValue(undefined),
    };
    service = new LandedCostInventoryTransactions(
      inventoryTransactionsService as any,
    );
  });

  describe('recordInventoryTransactions', () => {
    it('records the inventory transactions of the allocated entries', async () => {
      const bill = {
        billDate: '2023-01-01',
        entries: [
          { id: 1, itemId: 10 },
          { id: 2, itemId: 11 },
        ],
      };
      const billLandedCost = {
        id: 99,
        allocateEntries: [{ entryId: 2, cost: 25, billLocatedCostId: 99 }],
      };
      const trx = { id: 'trx' };

      await service.recordInventoryTransactions(
        billLandedCost as any,
        bill as any,
        trx as any,
      );

      expect(
        inventoryTransactionsService.recordInventoryTransactions,
      ).toHaveBeenCalledWith(
        [
          {
            date: '2023-01-01',
            itemId: 11,
            direction: 'IN',
            quantity: null,
            rate: 25,
            transactionType: 'LandedCost',
            transactionId: 99,
            entryId: 2,
          },
        ],
        false,
        trx,
      );
    });
  });

  it('takes the cost out of the stock value of a source inventory item', async () => {
    await service.recordInventoryTransactions(
      {
        id: 99,
        amount: 25,
        fromTransactionEntryId: 8,
        allocateEntries: [{ entryId: 1, cost: 25, billLocatedCostId: 99 }],
      } as any,
      { billDate: '2023-01-01', entries: [{ id: 1, itemId: 10 }] } as any,
      undefined,
      12,
    );
    const [records] =
      inventoryTransactionsService.recordInventoryTransactions.mock.calls[0];

    expect(records.map((r) => [r.itemId, r.entryId, r.rate])).toEqual([
      [10, 1, 25],
      [12, 8, -25],
    ]);
  });

  it('writes both stock rows of a foreign cost in the home currency', async () => {
    await service.recordInventoryTransactions(
      {
        id: 99,
        amount: 100,
        localAmount: 110,
        exchangeRate: 1.1,
        fromTransactionEntryId: 8,
        allocateEntries: [{ entryId: 1, cost: 100, billLocatedCostId: 99 }],
      } as any,
      { billDate: '2023-01-01', entries: [{ id: 1, itemId: 10 }] } as any,
      undefined,
      12,
    );
    const [records] =
      inventoryTransactionsService.recordInventoryTransactions.mock.calls[0];

    expect(records[0].rate).toBeCloseTo(110, 6);
    expect(records[1].rate).toBe(-110);
  });

  describe('removeInventoryTransactions', () => {
    it('deletes the landed cost inventory transactions', async () => {
      const trx = { id: 'trx' };

      await service.removeInventoryTransactions(99, trx as any);

      expect(
        inventoryTransactionsService.deleteInventoryTransactions,
      ).toHaveBeenCalledWith(99, 'LandedCost', trx);
    });
  });
});
