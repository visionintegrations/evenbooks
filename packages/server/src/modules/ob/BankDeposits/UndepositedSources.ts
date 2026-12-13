import { Knex } from 'knex';

/**
 * Evenbooks A5 extension point: other Evenbooks modules (B1 customer deposits) register
 * documents that can be received into Undeposited Funds. Each one is then listed as an
 * undeposited item, can be selected in a bank deposit, and counts in the reconciliation.
 * The registry is module-level (not per request) because providers that use it may be
 * request-scoped.
 */
export interface UndepositedSourceItem {
  id: number;
  date: string;
  number: string | null;
  referenceNo: string | null;
  customerId: number;
  customerName: string | null;
  currencyCode: string;
  /** Base-currency amount held in Undeposited Funds. */
  amount: number;
  description?: string;
}

export interface UndepositedSource {
  /** Deposit line type, at most 20 characters (`ob_bank_deposit_lines.type`). */
  type: string;
  /** Live documents received into the given account (deposited ones included). */
  list(
    accountId: number,
    trx?: Knex.Transaction,
  ): Promise<UndepositedSourceItem[]>;
  /** Locks one document FOR UPDATE; null when it doesn't exist or isn't live. */
  lock(
    id: number,
    trx: Knex.Transaction,
  ): Promise<(UndepositedSourceItem & { depositAccountId: number }) | null>;
}

const sources = new Map<string, UndepositedSource>();

export function registerUndepositedSource(source: UndepositedSource) {
  sources.set(source.type, source);
}

export function getUndepositedSource(type: string) {
  return sources.get(type);
}

export function listUndepositedSources() {
  return [...sources.values()];
}

/** Built-in A5 types plus every registered source type. */
export function undepositedItemTypes() {
  return ['payment_received', 'sale_receipt', ...sources.keys()];
}
