import { Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { IBillLandedCostTransaction } from '../types/BillLandedCosts.types';
import { Bill } from '@/modules/Bills/models/Bill';
import { mergeLocatedWithBillEntries } from '../utils';
import { InventoryTransactionsService } from '@/modules/InventoryCost/commands/InventoryTransactions.service';
import { IInventoryTransactionRecord } from '@/modules/InventoryCost/types/InventoryCost.types';

@Injectable()
export class LandedCostInventoryTransactions {
  constructor(
    private readonly inventoryTransactionsService: InventoryTransactionsService,
  ) {}

  /**
   * Records inventory transactions.
   * @param {number} tenantId
   * @param {IBillLandedCostTransaction} billLandedCost
   * @param {IBill} bill -
   * @param {Knex.Transaction} trx
   * @param {number} sourceItemId - Inventory item the cost is taken from.
   */
  public recordInventoryTransactions = async (
    billLandedCost: IBillLandedCostTransaction,
    bill: Bill,
    trx?: Knex.Transaction,
    sourceItemId?: number,
  ) => {
    // Retrieve the merged allocated entries with bill entries.
    const allocateEntries = mergeLocatedWithBillEntries(
      billLandedCost.allocateEntries,
      bill.entries,
    );
    // Mappes the allocate cost entries to inventory transactions.
    const inventoryTransactions: IInventoryTransactionRecord[] =
      allocateEntries.map((allocateEntry) => ({
        date: bill.billDate,
        itemId: allocateEntry.entry.itemId,
        direction: 'IN',
        quantity: null,
        // In the home currency, as the ledger and the source row below.
        rate: allocateEntry.cost * (billLandedCost.exchangeRate || 1),
        transactionType: 'LandedCost',
        transactionId: billLandedCost.id,
        entryId: allocateEntry.entryId,
      }));
    // The ledger credits the inventory account of the source item, so its stock
    // value drops by the same amount and the valuation keeps matching.
    if (sourceItemId) {
      inventoryTransactions.push({
        date: bill.billDate,
        itemId: sourceItemId,
        direction: 'IN',
        quantity: null,
        rate: -(billLandedCost.localAmount ?? billLandedCost.amount),
        transactionType: 'LandedCost',
        transactionId: billLandedCost.id,
        entryId: billLandedCost.fromTransactionEntryId,
      });
    }
    // Writes inventory transactions.
    return this.inventoryTransactionsService.recordInventoryTransactions(
      inventoryTransactions,
      false,
      trx,
    );
  };

  /**
   * Deletes the inventory transaction.
   * @param {number} tenantId - Tenant id.
   * @param {number} landedCostId - Landed cost id.
   * @param {Knex.Transaction} trx - Knex transactions.
   * @returns
   */
  public removeInventoryTransactions = (
    landedCostId: number,
    trx?: Knex.Transaction,
  ) => {
    return this.inventoryTransactionsService.deleteInventoryTransactions(
      landedCostId,
      'LandedCost',
      trx,
    );
  };
}
