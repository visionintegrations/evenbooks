import { getRouteApi } from '@tanstack/react-router';
import { isSampleData } from '@/data/source';
import { ProfitAndLossPage } from './ProfitAndLossPage';
import { ReportViewerPage } from './ReportViewerPage';

const route = getRouteApi('/app/reports/$key');

/** `/reports/$key`: demo sessions keep the sample Profit and Loss screen; everything else uses the viewer. */
export function ReportRoute() {
  const { key } = route.useParams();
  const search = route.useSearch();
  if (key === 'profit-and-loss' && isSampleData()) return <ProfitAndLossPage />;
  return <ReportViewerPage key={key} reportKey={key} search={search} />;
}
