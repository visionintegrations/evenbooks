import type { Type } from '@nestjs/common';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ProfitLossSheetApplication } from '@/modules/FinancialStatements/modules/ProfitLossSheet/ProfitLossSheetApplication';
import { BalanceSheetApplication } from '@/modules/FinancialStatements/modules/BalanceSheet/BalanceSheetApplication';
import { TrialBalanceSheetApplication } from '@/modules/FinancialStatements/modules/TrialBalanceSheet/TrialBalanceSheetApplication';
import { CashflowSheetApplication } from '@/modules/FinancialStatements/modules/CashFlowStatement/CashflowSheetApplication';
import { ARAgingSummaryApplication } from '@/modules/FinancialStatements/modules/ARAgingSummary/ARAgingSummaryApplication';
import { APAgingSummaryApplication } from '@/modules/FinancialStatements/modules/APAgingSummary/APAgingSummaryApplication';
import type { ResolvedPeriod } from './period';

/**
 * Evenbooks M7.4e: which saved report types can be emailed on a schedule, and how each one is rendered.
 * Each entry names the engine "application" service (resolved through ModuleRef, so no upstream module has
 * to export it), the report ability the schedule owner needs, and how saved options map to the engine
 * query. Later report kinds (the M7.4d custom report builder, M7.4c budget vs actual) add one
 * `registerReportKind` call each; nothing else here changes.
 */
export interface ReportApplication {
  xlsx(query: any): Promise<Buffer>;
  pdf(query: any): Promise<Buffer>;
  table(query: any): Promise<any>;
}

export interface ReportKind {
  /** The saved report's `report_type`. */
  key: string;
  /** Used in the email subject and attachment names. */
  title: string;
  ability: { action: string; subject: string };
  /** As-of reports (balance sheet, aging) use the period's end date only. */
  asOf: boolean;
  application: Type<ReportApplication>;
  buildQuery(
    options: Record<string, unknown>,
    period: ResolvedPeriod,
  ): Record<string, unknown>;
}

const basisOf = (o: Record<string, unknown>) =>
  o.basis === 'cash' ? 'cash' : 'accrual';

/** The viewer's Rows option: active (default), non-zero, or all. */
const rowsOf = (o: Record<string, unknown>) => {
  if (o.rows === 'all') return { noneZero: false, noneTransactions: false };
  if (o.rows === 'nonzero') return { noneZero: true, noneTransactions: false };
  return { noneZero: false, noneTransactions: true };
};

const periodQuery = (o: Record<string, unknown>, p: ResolvedPeriod) => ({
  fromDate: p.fromDate,
  toDate: p.toDate,
  basis: basisOf(o),
  ...rowsOf(o),
});

const registry = new Map<string, ReportKind>();

export function registerReportKind(kind: ReportKind): void {
  registry.set(kind.key, kind);
}

export const reportKind = (key: string): ReportKind | undefined =>
  registry.get(key);

export const schedulableReportTypes = (): string[] => [...registry.keys()];

const report = (action: string) => ({
  action,
  subject: AbilitySubject.Report,
});

registerReportKind({
  key: 'profit-and-loss',
  title: 'Profit and Loss',
  ability: report(ReportsAction.READ_PROFIT_LOSS),
  asOf: false,
  application: ProfitLossSheetApplication,
  buildQuery: (o, p) => ({ ...periodQuery(o, p), displayColumnsType: 'total' }),
});

registerReportKind({
  key: 'profit-and-loss-by-month',
  title: 'Profit and Loss by Month',
  ability: report(ReportsAction.READ_PROFIT_LOSS),
  asOf: false,
  application: ProfitLossSheetApplication,
  buildQuery: (o, p) => ({
    ...periodQuery(o, p),
    displayColumnsType: 'date_periods',
    displayColumnsBy: 'month',
  }),
});

registerReportKind({
  key: 'balance-sheet',
  title: 'Balance Sheet',
  ability: report(ReportsAction.READ_BALANCE_SHEET),
  asOf: true,
  application: BalanceSheetApplication,
  buildQuery: (o, p) => ({ ...periodQuery(o, p), displayColumnsType: 'total' }),
});

registerReportKind({
  key: 'trial-balance',
  title: 'Trial Balance',
  ability: report(ReportsAction.READ_TRIAL_BALANCE_SHEET),
  asOf: false,
  application: TrialBalanceSheetApplication,
  buildQuery: (o, p) => periodQuery(o, p),
});

registerReportKind({
  key: 'statement-of-cash-flows',
  title: 'Statement of Cash Flows',
  ability: report(ReportsAction.READ_CASHFLOW),
  asOf: false,
  application: CashflowSheetApplication,
  buildQuery: (o, p) => ({
    fromDate: p.fromDate,
    toDate: p.toDate,
    displayColumnsType: 'total',
    ...rowsOf(o),
  }),
});

registerReportKind({
  key: 'ar-aging-summary',
  title: 'A/R Aging Summary',
  ability: report(ReportsAction.READ_AR_AGING_SUMMARY),
  asOf: true,
  application: ARAgingSummaryApplication,
  buildQuery: (_o, p) => ({ asDate: p.toDate }),
});

registerReportKind({
  key: 'ap-aging-summary',
  title: 'A/P Aging Summary',
  ability: report(ReportsAction.READ_AP_AGING_SUMMARY),
  asOf: true,
  application: APAgingSummaryApplication,
  buildQuery: (_o, p) => ({ asDate: p.toDate }),
});
