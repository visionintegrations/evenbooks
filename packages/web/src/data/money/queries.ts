/** TanStack Query definitions for M8 P2 money movement (keys start with 'money'). */
import { queryOptions } from '@tanstack/react-query';
import { moneyDs } from './source';

export const mq = {
  undepositedItems: () =>
    queryOptions({ queryKey: ['money', 'undeposited'], queryFn: () => moneyDs().undepositedItems() }),
  bankDeposit: (id: string) =>
    queryOptions({ queryKey: ['money', 'bank-deposit', id], queryFn: () => moneyDs().bankDeposit(id) }),
  transfer: (id: string) =>
    queryOptions({ queryKey: ['money', 'transfer', id], queryFn: () => moneyDs().transfer(id) }),
  cardCredit: (id: string) =>
    queryOptions({ queryKey: ['money', 'card-credit', id], queryFn: () => moneyDs().cardCredit(id) }),
};

/** Keys a money movement save or void invalidates: these documents, account balances, payments, bank feed. */
export const MONEY_KEYS = [['money'], ['accounts'], ['deposit-accounts'], ['payments'], ['banking']] as const;
