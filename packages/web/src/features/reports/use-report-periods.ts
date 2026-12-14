import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';
import { todayIso } from '@/lib/dates';
import { fiscalPresets } from '@/lib/fiscal-year';
import { PERIODS, withFiscalPresets } from './pnl';

/** Report periods, including the fiscal-year ones computed from the company's first month of fiscal year. */
export function useReportPeriods(): typeof PERIODS {
  const fy = useQuery(q.fiscalYear());
  const startMonth = fy.data?.startMonth ?? 1;
  return useMemo(() => withFiscalPresets(PERIODS, fiscalPresets(todayIso(), startMonth)), [startMonth]);
}
