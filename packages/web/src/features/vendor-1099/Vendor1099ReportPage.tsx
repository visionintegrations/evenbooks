import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Label, Select } from '@/components/ui/input';
import { LoadError, Loading } from '@/components/ui/query-state';
import { ds } from '@/data/source';
import { todayIso } from '@/lib/dates';
import { DetailTable, SummaryTable } from './Vendor1099Tables';
import { defaultTaxYear, taxYearChoices } from './vendor-1099-logic';

export const VENDOR_1099_REPORT_KEYS = ['vendor-1099', 'vendor-1099-summary'] as const;

/**
 * The two 1099 reports in the report centre: the contractor summary (vendor x box) and the transaction detail
 * (each payment line that counts, then the ones left out and why). Cash basis, calendar year.
 */
export function Vendor1099ReportPage({ reportKey }: { reportKey: string }) {
  const today = todayIso();
  const [year, setYear] = useState(() => defaultTaxYear(today));
  const [include, setInclude] = useState<'above_threshold' | 'all'>('above_threshold');
  const isSummary = reportKey === 'vendor-1099-summary';
  const boxes = useQuery({ queryKey: ['tax-form-boxes', year], queryFn: () => ds().taxFormBoxes(year) });
  const summary = useQuery({
    queryKey: ['vendor-1099-summary', year, include],
    queryFn: () => ds().vendor1099Summary(year, include),
    enabled: isSummary && Boolean(boxes.data),
  });
  const detail = useQuery({
    queryKey: ['vendor-1099-detail', year],
    queryFn: () => ds().vendor1099Detail(year),
    enabled: !isSummary && Boolean(boxes.data),
  });

  const body = () => {
    if (boxes.isPending) return <Loading />;
    if (boxes.isError) return <LoadError error={boxes.error} onRetry={() => void boxes.refetch()} />;
    if (!boxes.data) {
      return <p className="text-sm text-muted">1099 tracking is not available on this server yet.</p>;
    }
    const current = isSummary ? summary : detail;
    if (current.isPending) return <Loading />;
    if (current.isError) return <LoadError error={current.error} onRetry={() => void current.refetch()} />;
    if (isSummary && summary.data) return <SummaryTable summary={summary.data} boxes={boxes.data.boxes} />;
    if (detail.data) {
      return (
        <div className="space-y-6">
          <DetailTable rows={detail.data.rows} label="Payments that count" />
          <div>
            <h2 className="mb-2 text-sm font-semibold">Left out</h2>
            <DetailTable rows={detail.data.excluded} label="Payments left out" excluded />
          </div>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <p className="text-sm">
        <Link to="/reports" className="text-primary hover:underline">
          Back to reports
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">
        {isSummary ? '1099 Contractor Summary' : '1099 Transaction Detail Report'}
      </h1>
      <p className="mt-1 text-sm text-muted">
        What you paid vendors tracked for 1099 from accounts mapped to a form box, by payment date. Card
        payments are left out because the card company reports them.
      </p>
      <div className="mt-4 flex flex-wrap gap-4">
        <div>
          <Label htmlFor="report-1099-year">Tax year</Label>
          <Select id="report-1099-year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {taxYearChoices(today).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        </div>
        {isSummary ? (
          <div>
            <Label htmlFor="report-1099-include">Vendors</Label>
            <Select
              id="report-1099-include"
              value={include}
              onChange={(e) => setInclude(e.target.value as 'above_threshold' | 'all')}
            >
              <option value="above_threshold">At or above a threshold</option>
              <option value="all">All tracked vendors</option>
            </Select>
          </div>
        ) : null}
      </div>
      <div className="mt-6">{body()}</div>
    </div>
  );
}
