/** Sample-data fiscal year and Close the books: kept in memory, never sent anywhere. */
import type { DataSource } from '@/data/source';
import type { ClosingDateSettings } from '@/data/types';
import { todayIso } from '@/lib/dates';
import { fiscalYearContaining, previousFiscalYear } from '@/lib/fiscal-year';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

let startMonth = 1;
let closing: ClosingDateSettings = { closingDate: null, mode: 'warn', hasPassword: false };

const view = () => {
  const today = todayIso();
  return {
    startMonth,
    thisFiscalYear: fiscalYearContaining(today, startMonth),
    lastFiscalYear: previousFiscalYear(today, startMonth),
    editable: true,
  };
};

export const yearEndMock: Pick<
  DataSource,
  'fiscalYear' | 'saveFiscalYearStartMonth' | 'closingDate' | 'saveClosingDate' | 'clearClosingDate'
> = {
  fiscalYear: () => latency(view()),
  saveFiscalYearStartMonth: (m) => {
    startMonth = m;
    return latency(view());
  },
  closingDate: () => latency(closing),
  saveClosingDate: (input) => {
    closing = {
      closingDate: input.closingDate,
      mode: input.mode,
      hasPassword: input.mode === 'password' && (closing.hasPassword || Boolean(input.password)),
    };
    return latency(closing);
  },
  clearClosingDate: () => {
    closing = { closingDate: null, mode: 'warn', hasPassword: false };
    return latency(closing);
  },
};

export function resetYearEndMock(): void {
  startMonth = 1;
  closing = { closingDate: null, mode: 'warn', hasPassword: false };
}
