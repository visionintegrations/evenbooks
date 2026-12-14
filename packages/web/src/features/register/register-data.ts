/**
 * M8 P7 register data: one account's lines from the Evenbooks transaction report. Engine only; sample sessions show
 * a notice instead (the fixtures have no ledger lines).
 */
import { queryOptions } from '@tanstack/react-query';
import { request } from '@/data/engine/http';
import { isSampleData } from '@/data/source';
import { mapObReport, type ObRawReport } from '@/features/reports/report-model';
import { registerFromReport, type RegisterData } from './register-logic';

const OPEN_END = '2099-12-31';

/** Query of `GET /api/ob/reports/transactions` for one account's register. Pure; exported for tests. */
export function registerQuery(accountId: string, range: { from: string; to: string }) {
  return {
    accountIds: accountId,
    includeSubaccounts: false,
    openingBalance: true,
    groupBy: 'account',
    layout: 'lines',
    basis: 'accrual',
    fromDate: range.from || undefined,
    // The report defaults an open end to the end of this year; a register shows future-dated lines too.
    toDate: range.to || OPEN_END,
  };
}

export async function fetchRegister(
  accountId: string,
  range: { from: string; to: string },
): Promise<RegisterData> {
  const raw = await request<ObRawReport>('GET', '/api/ob/reports/transactions', {
    query: registerQuery(accountId, range),
  });
  return registerFromReport(mapObReport(raw));
}

export const registerQueries = {
  register: (accountId: string, range: { from: string; to: string }) =>
    queryOptions({
      queryKey: ['register', accountId, range.from, range.to],
      queryFn: () => fetchRegister(accountId, range),
      enabled: !isSampleData(),
    }),
};
