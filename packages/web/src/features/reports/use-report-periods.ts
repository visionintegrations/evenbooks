import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';
import { todayIso } from '@/lib/dates';
import { fiscalPresets } from '@/lib/fiscal-year';
import { PERIODS, withFiscalPresets } from './pnl';

/**
 * The company's first month of the fiscal year (1-12) from `ds().fiscalYear()`. `loading` is true until the setting
 * has loaded (or failed, which falls back to January), so callers can hold back date-dependent queries.
 */
export function useFiscalStartMonth(): { startMonth: number; loading: boolean } {
  const fy = useQuery(q.fiscalYear());
  return { startMonth: fy.data?.startMonth ?? 1, loading: fy.isPending };
}

/** Report periods, including the fiscal-year ones computed from the company's first month of fiscal year. */
export function useReportPeriods(): typeof PERIODS {
  const { startMonth } = useFiscalStartMonth();
  // Keyed on today too, so a page left open past midnight (or a fiscal-year boundary) recomputes the ranges.
  const today = todayIso();
  return useMemo(() => withFiscalPresets(PERIODS, fiscalPresets(today, startMonth)), [today, startMonth]);
}
