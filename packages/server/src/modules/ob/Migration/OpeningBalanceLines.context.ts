import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Evenbooks M1: set only by the QuickBooks migration import while it creates/edits converted open
 * invoices and bills. Inside it, the engine accepts Opening Balance Equity as the account of a
 * description-only line; every other caller keeps the normal income/expense account checks.
 */
const openingBalanceLines = new AsyncLocalStorage<true>();

export const runWithOpeningBalanceLines = <T>(work: () => Promise<T>) =>
  openingBalanceLines.run(true, work);

export const allowsOpeningBalanceEquityLines = (): boolean =>
  openingBalanceLines.getStore() === true;
