import { queryOptions } from '@tanstack/react-query';
import { mockApi } from '@/mocks/api';

/**
 * Query definitions shared by the screens. Phase 1: every queryFn reads the mock layer.
 * Keep keys stable; Phase 2 swaps the queryFn for the typed engine client.
 */
export const q = {
  organizations: () =>
    queryOptions({ queryKey: ['organizations'], queryFn: mockApi.organizations, staleTime: Infinity }),
  notifications: () => queryOptions({ queryKey: ['notifications'], queryFn: mockApi.notifications }),
  customers: () => queryOptions({ queryKey: ['customers'], queryFn: mockApi.customers }),
  products: () => queryOptions({ queryKey: ['products'], queryFn: mockApi.products, staleTime: Infinity }),
  taxRates: () => queryOptions({ queryKey: ['tax-rates'], queryFn: mockApi.taxRates, staleTime: Infinity }),
  nextInvoiceNumber: () =>
    queryOptions({ queryKey: ['invoices', 'next-number'], queryFn: mockApi.nextInvoiceNumber }),
  dashboard: () => queryOptions({ queryKey: ['dashboard'], queryFn: mockApi.dashboard }),
  bankAccounts: () => queryOptions({ queryKey: ['bank-accounts'], queryFn: mockApi.bankAccounts }),
  feed: (accountId: string) =>
    queryOptions({ queryKey: ['bank-feed', accountId], queryFn: () => mockApi.feed(accountId) }),
  profitAndLoss: () =>
    queryOptions({ queryKey: ['reports', 'profit-and-loss'], queryFn: mockApi.profitAndLoss }),
};
