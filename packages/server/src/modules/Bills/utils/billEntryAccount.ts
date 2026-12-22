import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';

/**
 * Evenbooks: the account a bill line posts to. An inventory item goes to its
 * inventory account, whatever cost account the line carries. The bill ledger,
 * the cash basis ledger and the landed cost all read it here, so a landed cost
 * credits the account the source line really debited.
 * @param {ItemEntry} entry - Bill line, with its item.
 */
export const billEntryAccountId = (
  entry: Pick<ItemEntry, 'costAccountId'> & {
    item?: {
      type?: string;
      inventoryAccountId?: number;
      costAccountId?: number;
    } | null;
  },
): number | undefined =>
  entry.item?.type === 'inventory'
    ? entry.item.inventoryAccountId
    : (entry.costAccountId ?? entry.item?.costAccountId);
