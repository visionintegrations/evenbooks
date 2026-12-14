/**
 * Data seam of the opening-balance wizard: the engine for signed-in sessions, the in-memory sample otherwise
 * (picked at call time, like `ds()`), plus the wizard's query definitions.
 */
import { queryOptions } from '@tanstack/react-query';
import { openingBalancesEngine } from '@/data/engine/openingBalances';
import { getSession } from '@/lib/auth/session';
import { openingBalancesSample } from './mocks';
import type { OpeningBalancesSource } from './types';

export const obs = (): OpeningBalancesSource =>
  getSession()?.mode === 'api' ? openingBalancesEngine : openingBalancesSample;

export const OB_KEY = ['opening-balances'] as const;

export const obq = {
  /** The page-load probe: an empty dry-run tells whether an opening journal was already posted. */
  probe: (date: string) =>
    queryOptions({
      queryKey: [...OB_KEY, 'probe', date],
      queryFn: () => obs().dryRun({ conversionDate: date, lines: [] }),
      staleTime: Infinity,
    }),
  journal: (id: string) =>
    queryOptions({ queryKey: [...OB_KEY, 'journal', id], queryFn: () => obs().journal(id) }),
  closingDate: () =>
    queryOptions({ queryKey: [...OB_KEY, 'closing-date'], queryFn: () => obs().closingDate() }),
};
