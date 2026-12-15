/**
 * M8 P6 (G16): the top-bar search's engine results. Pure: maps a `GET /api/search` hit to its result group and the
 * route that opens its form. Types with no form in the new app yet open their list.
 */
import type { EngineSearchResult, EngineSearchType } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

export type EngineGroup = 'Transactions' | 'Contacts' | 'Products and services' | 'Accounts';

const GROUP: Record<EngineSearchType, EngineGroup> = {
  customer: 'Contacts',
  vendor: 'Contacts',
  item: 'Products and services',
  account: 'Accounts',
  invoice: 'Transactions',
  bill: 'Transactions',
  estimate: 'Transactions',
  receipt: 'Transactions',
  payment_received: 'Transactions',
  bill_payment: 'Transactions',
  expense: 'Transactions',
  credit_note: 'Transactions',
  manual_journal: 'Transactions',
  bank_deposit: 'Transactions',
  vendor_credit: 'Transactions',
};

export const TYPE_LABEL: Record<EngineSearchType, string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  item: 'Product/service',
  account: 'Account',
  invoice: 'Invoice',
  bill: 'Bill',
  estimate: 'Estimate',
  receipt: 'Sales receipt',
  payment_received: 'Payment',
  bill_payment: 'Bill payment',
  expense: 'Expense',
  credit_note: 'Credit memo',
  manual_journal: 'Journal entry',
  bank_deposit: 'Deposit',
  vendor_credit: 'Vendor credit',
};

/** The route that opens the result: its form, or its list when the new app has no form for the type yet. */
export function searchResultPath(r: Pick<EngineSearchResult, 'type' | 'id'>): string {
  const id = encodeURIComponent(r.id);
  switch (r.type) {
    case 'customer':
      return `/customers/${id}`;
    case 'vendor':
      return `/vendors/${id}`;
    case 'item':
      return `/products/${id}`;
    case 'account':
      return `/chart-of-accounts/${id}`;
    case 'invoice':
      return `/invoices/${id}`;
    case 'bill':
      return `/bills/${id}`;
    case 'estimate':
      return `/estimates/${id}`;
    case 'payment_received':
      return `/payments/${id}`;
    case 'bill_payment':
      return `/bill-payments/${id}`;
    case 'expense':
      return `/expenses/${id}`;
    case 'manual_journal':
      return `/journal-entries/${id}`;
    case 'receipt':
    case 'credit_note':
      return '/sales/all';
    case 'bank_deposit':
      return '/banking';
    case 'vendor_credit':
      return `/vendor-credits/${id}`;
  }
}

export interface EngineSearchRow {
  group: EngineGroup;
  label: string;
  sub: string;
  to: string;
}

/** One line per hit. The engine titles transactions itself ("Invoice #1001"); the sub line adds contact, date, amount. */
export function engineSearchRow(r: EngineSearchResult): EngineSearchRow {
  const group = GROUP[r.type];
  const txn = group === 'Transactions';
  const sub = [
    txn ? r.subtitle : TYPE_LABEL[r.type],
    txn ? '' : r.subtitle,
    r.date ? formatDate(r.date) : '',
    r.amount !== null && txn ? formatMoney(r.amount, { symbol: true }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { group, label: r.title, sub, to: searchResultPath(r) };
}

export const ENGINE_GROUPS: EngineGroup[] = ['Transactions', 'Contacts', 'Products and services', 'Accounts'];
