import { getRouteApi } from '@tanstack/react-router';
import { ReportBuilderPage } from './ReportBuilderPage';

const route = getRouteApi('/app/reports/builder');

/** `/reports/builder[?id=]`: a new builder report, or a saved one reopened. */
export function ReportBuilderRoute() {
  const { id } = route.useSearch();
  return <ReportBuilderPage savedId={id} />;
}
