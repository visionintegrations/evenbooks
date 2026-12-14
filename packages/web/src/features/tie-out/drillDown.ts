import type { TieOutLine, TieOutRun } from '@/data/engine/tieOut';

/**
 * Where a tie-out line links to in Evenbooks, or null when there is nowhere useful to go.
 *
 * THIS IS THE SINGLE PLACE to repoint drill-down links. When the report-centre routes land (trial balance,
 * balance sheet, aging and account register pages; another team's open PR #22), change the targets here only.
 * Until then:
 * - Profit and Loss -> /reports/profit-and-loss with the run's dates and basis as search params (the page
 *   ignores them today; they are ready for when it reads them).
 * - Trial Balance / Balance Sheet -> the chart of accounts (there is no account register page yet), only for
 *   lines matched to an account.
 * - A/R aging -> the customer's detail page.
 * - A/P aging -> no link yet (there is no vendor detail page).
 */
export function tieOutDrillDown(
  run: Pick<TieOutRun, 'report' | 'fromDate' | 'toDate' | 'basis'>,
  line: Pick<TieOutLine, 'accountId' | 'contactId'>,
): string | null {
  switch (run.report) {
    case 'profit-loss': {
      const params = new URLSearchParams();
      if (run.fromDate) params.set('from', run.fromDate);
      params.set('to', run.toDate);
      params.set('basis', run.basis);
      return `/reports/profit-and-loss?${params.toString()}`;
    }
    case 'trial-balance':
    case 'balance-sheet':
      return line.accountId !== null && line.accountId !== undefined ? '/chart-of-accounts' : null;
    case 'ar-aging':
      return line.contactId !== null && line.contactId !== undefined ? `/customers/${line.contactId}` : null;
    case 'ap-aging':
      return null;
    default:
      return null;
  }
}
