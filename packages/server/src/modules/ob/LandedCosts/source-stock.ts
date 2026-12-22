import { InventoryAverageCostMethod } from '@/modules/InventoryCost/commands/InventoryAverageCostMethod';
import { InventoryTransaction } from '@/modules/InventoryCost/models/InventoryTransaction';

type Exceeds = (amount: number, value: number) => boolean;

/**
 * The stock value after each date's receipts and after each date's sales, by average cost.
 * Receipts of one date have no order between them, so the value inside them means nothing.
 */
const stockValues = (transactions: InventoryTransaction[]) => {
  const lots = new InventoryAverageCostMethod().trackingCostTransactions(
    transactions,
  );
  const groupOf = (lot) => `${new Date(lot.date).getTime()}-${lot.direction}`;
  let value = 0;

  return lots.flatMap((lot, index) => {
    value += lot.direction === 'IN' ? Number(lot.cost) : -Number(lot.cost);
    const next = lots[index + 1];

    return next && groupOf(next) === groupOf(lot)
      ? []
      : [{ date: new Date(lot.date), value }];
  });
};

/**
 * Whether the item's stock carries the amount a landed cost takes from it: today, and at any
 * time since the landed cost's date.
 * @param {InventoryTransaction[]} transactions - All stock rows of the source item in costing
 * order, with those of the landed cost.
 * @param {number} landedCostId
 * @param {Exceeds} exceeds - Compares two amounts in the home currency.
 */
export const isLandedCostCoveredByStock = (
  transactions: InventoryTransaction[],
  landedCostId: number,
  exceeds: Exceeds,
): boolean => {
  const isOwnRow = (row: InventoryTransaction) =>
    row.transactionType === 'LandedCost' &&
    Number(row.transactionId) === Number(landedCostId);
  const ownRows = transactions.filter(isOwnRow);

  // The item can also receive a part of the cost itself.
  const taken = -ownRows.reduce((sum, row) => sum + Number(row.rate), 0);
  if (!exceeds(taken, 0)) {
    return true;
  }
  const valueToday =
    stockValues(transactions.filter((row) => !isOwnRow(row))).at(-1)?.value ??
    0;
  if (exceeds(taken, valueToday)) {
    return false;
  }
  const from = new Date(ownRows[0].date);

  return stockValues(transactions)
    .filter(({ date }) => date >= from)
    .every(({ value }) => !exceeds(0, value));
};
