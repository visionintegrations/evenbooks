import { getRouteApi } from '@tanstack/react-router';
import { isSampleData } from '@/data/source';
import { ProfitAndLossPage } from './ProfitAndLossPage';
import { ReportViewerPage } from './ReportViewerPage';
import {
  MILEAGE_REPORT_KEY,
  MileageDeductionReportPage,
} from '@/features/mileage/MileageDeductionReportPage';
import { AuditLogReportPage } from '@/features/audit-log/AuditLogReportPage';
import { AUDIT_LOG_REPORT_KEY } from '@/features/audit-log/audit-log-model';
import { Vendor1099ReportPage, VENDOR_1099_REPORT_KEYS } from '@/features/vendor-1099/Vendor1099ReportPage';
import {
  REALIZED_REPORT_KEY,
  RealizedGainLossReportPage,
  UNREALIZED_REPORT_KEY,
  UnrealizedGainLossReportPage,
} from '@/features/fx-revaluation/GainLossReportPages';

const route = getRouteApi('/app/reports/$key');

/** `/reports/$key`: demo sessions keep the sample Profit and Loss screen; everything else uses the viewer. */
export function ReportRoute() {
  const { key } = route.useParams();
  const search = route.useSearch();
  if (key === 'profit-and-loss' && isSampleData()) return <ProfitAndLossPage />;
  if ((VENDOR_1099_REPORT_KEYS as readonly string[]).includes(key))
    return <Vendor1099ReportPage reportKey={key} />;
  if (key === MILEAGE_REPORT_KEY) return <MileageDeductionReportPage />;
  if (key === AUDIT_LOG_REPORT_KEY) return <AuditLogReportPage />;
  if (key === REALIZED_REPORT_KEY) return <RealizedGainLossReportPage />;
  if (key === UNREALIZED_REPORT_KEY) return <UnrealizedGainLossReportPage />;
  return <ReportViewerPage key={key} reportKey={key} search={search} />;
}
