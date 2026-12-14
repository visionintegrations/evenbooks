import { queryOptions } from '@tanstack/react-query';
import { sds, type StatementParams, type BalanceStatus } from './sales-docs';

/** Queries for estimates, delayed charges/credits and statements (see `sales-docs.ts`). */
export const sq = {
  modules: () =>
    queryOptions({ queryKey: ['sales-doc-modules'], queryFn: () => sds().modules(), staleTime: 60_000 }),
  estimates: () => queryOptions({ queryKey: ['estimates', 'list'], queryFn: () => sds().estimates() }),
  estimate: (id: string) =>
    queryOptions({ queryKey: ['estimates', 'one', id], queryFn: () => sds().estimate(id) }),
  estimateProgress: (id: string) =>
    queryOptions({ queryKey: ['estimates', 'progress', id], queryFn: () => sds().estimateProgress(id) }),
  acceptanceLink: (id: string) =>
    queryOptions({ queryKey: ['estimates', 'link', id], queryFn: () => sds().acceptanceLink(id) }),
  sourceEstimate: (invoiceId: string) =>
    queryOptions({
      queryKey: ['invoices', 'source-estimate', invoiceId],
      queryFn: () => sds().sourceEstimate(invoiceId),
    }),
  openDelayed: (customerId: string) =>
    queryOptions({
      queryKey: ['delayed', 'open', customerId],
      queryFn: () => sds().delayedTxns({ customerId, status: 'open' }),
      enabled: Boolean(customerId),
    }),
  customerDelayed: (customerId: string) =>
    queryOptions({
      queryKey: ['delayed', 'customer', customerId],
      queryFn: () => sds().delayedTxns({ customerId }),
    }),
  delayed: (id: string) =>
    queryOptions({ queryKey: ['delayed', 'one', id], queryFn: () => sds().delayedTxn(id) }),
  recipients: (params: StatementParams, status: BalanceStatus) =>
    queryOptions({
      queryKey: ['statements', 'recipients', params, status],
      queryFn: () => sds().statementRecipients(params, status),
    }),
  customerStatements: (customerId: string) =>
    queryOptions({
      queryKey: ['statements', 'customer', customerId],
      queryFn: () => sds().statements(customerId),
    }),
};

/** Keys an estimate or delayed-transaction save invalidates (invoices too: conversions create them). */
export const SALES_DOC_KEYS = [
  ['estimates'],
  ['delayed'],
  ['statements'],
  ['invoices'],
  ['customers'],
  ['list-totals'],
] as const;
