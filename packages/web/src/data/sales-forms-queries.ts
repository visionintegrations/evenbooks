/** TanStack Query definitions for P4c sales receipts, refund receipts and credit memo rows (keys start 'sales-forms'). */
import { queryOptions } from '@tanstack/react-query';
import { sfs } from './sales-forms';

export const sfq = {
  salesReceipts: (customerId?: string) =>
    queryOptions({
      queryKey: ['sales-forms', 'sales-receipts', customerId ?? 'all'],
      queryFn: () => sfs().salesReceipts({ customerId }),
    }),
  salesReceipt: (id: string) =>
    queryOptions({ queryKey: ['sales-forms', 'sales-receipt', id], queryFn: () => sfs().salesReceipt(id) }),
  refundReceipts: (customerId?: string) =>
    queryOptions({
      queryKey: ['sales-forms', 'refund-receipts', customerId ?? 'all'],
      queryFn: () => sfs().refundReceipts({ customerId }),
    }),
  refundReceipt: (id: string) =>
    queryOptions({ queryKey: ['sales-forms', 'refund-receipt', id], queryFn: () => sfs().refundReceipt(id) }),
  creditMemos: (customerId?: string) =>
    queryOptions({
      queryKey: ['sales-forms', 'credit-memos', customerId ?? 'all'],
      queryFn: () => sfs().creditMemos({ customerId }),
    }),
  /** Every credit memo (all pages), for figures that must count them all. */
  allCreditMemos: () =>
    queryOptions({
      queryKey: ['sales-forms', 'credit-memos', 'every'],
      queryFn: () => sfs().creditMemos({ all: true }),
    }),
  creditMemo: (id: string) =>
    queryOptions({ queryKey: ['sales-forms', 'credit-memo', id], queryFn: () => sfs().creditMemo(id) }),
  creditMemoActivity: (id: string) =>
    queryOptions({
      queryKey: ['sales-forms', 'credit-memo-activity', id],
      queryFn: () => sfs().creditMemoActivity(id),
    }),
  /** Open credit memos and unapplied payments for Receive payment's Credits grid. */
  customerCredits: (customerId: string) =>
    queryOptions({
      queryKey: ['sales-forms', 'customer-credits', customerId],
      queryFn: () => sfs().customerCredits(customerId),
    }),
};

/** Keys a receipt save or void invalidates: these lists, balances, the deposit list, customer and list totals. */
export const SALES_FORM_KEYS = [
  ['sales-forms'],
  ['list-totals'],
  ['accounts'],
  ['customers'],
  ['money'],
  ['banking'],
] as const;
