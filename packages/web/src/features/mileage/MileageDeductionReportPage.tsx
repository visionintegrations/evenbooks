/**
 * "Mileage Deduction" in the report centre (Expenses and purchases): per vehicle, each trip with its miles, the
 * standard rate in force on its date and the deduction (rounded per trip, so rows add up to the totals), then
 * vehicle subtotals and a grand total. If a business trip in the period has no rate, the engine refuses with
 * MILEAGE_RATE_MISSING and we list the dates instead of showing a partial deduction.
 */
import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Input, Label, Select } from '@/components/ui/input';
import { Money } from '@/components/ui/misc';
import { LoadError, Loading } from '@/components/ui/query-state';
import { mileageQ } from '@/data/queries';
import type { MileageDeductionReport } from '@/data/types';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatMiles, formatRatePerMile } from '@/lib/scaled';
import { missingRateDates, PURPOSE_LABEL } from './mileage-logic';

export const MILEAGE_REPORT_KEY = 'mileage-deduction';

export function MileageDeductionReportPage() {
  const today = todayIso();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [vehicleId, setVehicleId] = useState('');
  const vehicles = useQuery(mileageQ.vehicles());
  const report = useQuery({ ...mileageQ.deduction(from, to, vehicleId || undefined), retry: false });
  const missing = report.isError ? missingRateDates(report.error) : null;

  const body = () => {
    if (!from || !to) return <p className="text-sm text-muted">Choose a start and end date.</p>;
    if (to < from) return <p className="text-sm text-danger">The end date is before the start date.</p>;
    if (missing) {
      return (
        <div role="alert" className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
          <p className="font-medium">No mileage rate covers some business trips in this period.</p>
          <p className="mt-1">
            Add a rate that starts on or before {missing.length === 1 ? 'this date' : 'these dates'}, then run
            the report again:
          </p>
          <ul className="mt-1 list-disc pl-5" aria-label="Dates without a rate">
            {missing.map((d) => (
              <li key={d} className="num">
                {formatDate(d)}
              </li>
            ))}
          </ul>
          <Link
            to="/settings"
            search={{ tab: 'expenses' }}
            className="mt-2 inline-block text-primary hover:underline"
          >
            Go to mileage rates
          </Link>
        </div>
      );
    }
    if (report.isError) return <LoadError error={report.error} onRetry={() => void report.refetch()} />;
    if (report.isPending) return <Loading label="Running the report…" />;
    return <ReportTable report={report.data} />;
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <p className="text-sm">
        <Link to="/reports" className="text-primary hover:underline">
          Back to reports
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Mileage Deduction</h1>
      <p className="mt-1 text-sm text-muted">
        Business miles times the standard mileage rate in force on each trip date, by vehicle. Personal miles
        are shown for reference and have no deduction.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <div>
          <Label htmlFor="mileage-report-from">From</Label>
          <Input
            id="mileage-report-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="mileage-report-to">To</Label>
          <Input id="mileage-report-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="mileage-report-vehicle">Vehicle</Label>
          <Select
            id="mileage-report-vehicle"
            className="w-48"
            value={vehicleId}
            onChange={(e) => setVehicleId(e.target.value)}
          >
            <option value="">All vehicles</option>
            {(vehicles.data ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="mt-6">{body()}</div>
    </div>
  );
}

function ReportTable({ report }: { report: MileageDeductionReport }) {
  if (!report.vehicles.length) return <p className="text-sm text-muted">No trips in this period.</p>;
  const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted';
  return (
    <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full border-collapse text-sm" aria-label="Mileage Deduction">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th scope="col" className={`${th} text-left`}>
              Date
            </th>
            <th scope="col" className={`${th} text-left`}>
              Purpose type
            </th>
            <th scope="col" className={`${th} text-left`}>
              Purpose
            </th>
            <th scope="col" className={`${th} text-right`}>
              Miles
            </th>
            <th scope="col" className={`${th} text-right`}>
              Rate per mile
            </th>
            <th scope="col" className={`${th} text-right`}>
              Deduction
            </th>
          </tr>
        </thead>
        <tbody>
          {report.vehicles.map((v) => (
            <Fragment key={v.vehicleId}>
              <tr className="border-b border-border">
                <th scope="rowgroup" colSpan={6} className="px-3 pb-1 pt-3 text-left font-semibold">
                  {v.vehicleName}
                </th>
              </tr>
              {v.rows.map((r) => (
                <tr key={r.tripId} className="border-b border-border">
                  <td className="num px-3 py-1.5 pl-6">{formatDate(r.tripDate)}</td>
                  <td className="px-3 py-1.5">{PURPOSE_LABEL[r.purposeType]}</td>
                  <td className="px-3 py-1.5">{r.purpose}</td>
                  <td className="num px-3 py-1.5 text-right">{formatMiles(r.miles)}</td>
                  <td className="num px-3 py-1.5 text-right">
                    {r.ratePerMile === null ? '' : formatRatePerMile(r.ratePerMile)}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {r.purposeType === 'business' ? <Money>{formatMoney(r.deduction)}</Money> : null}
                  </td>
                </tr>
              ))}
              <tr className="border-b border-border font-medium" aria-label={`Total for ${v.vehicleName}`}>
                <td colSpan={3} className="px-3 py-1.5 pl-6">
                  Total for {v.vehicleName}
                  <span className="ml-2 text-xs font-normal text-muted">
                    Business <span className="num">{formatMiles(v.businessMiles)}</span> mi · Personal{' '}
                    <span className="num">{formatMiles(v.personalMiles)}</span> mi
                  </span>
                </td>
                <td className="num px-3 py-1.5 text-right">
                  {formatMiles(v.businessMiles + v.personalMiles)}
                </td>
                <td />
                <td className="px-3 py-1.5 text-right">
                  <Money>{formatMoney(v.deduction)}</Money>
                </td>
              </tr>
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-surface-2 font-semibold" aria-label="Total">
            <td colSpan={3} className="px-3 py-2">
              Total
              <span className="ml-2 text-xs font-normal text-muted">
                Business <span className="num">{formatMiles(report.total.businessMiles)}</span> mi · Personal{' '}
                <span className="num">{formatMiles(report.total.personalMiles)}</span> mi
              </span>
            </td>
            <td className="num px-3 py-2 text-right">
              {formatMiles(report.total.businessMiles + report.total.personalMiles)}
            </td>
            <td />
            <td className="px-3 py-2 text-right" data-testid="mileage-total-deduction">
              <Money>{formatMoney(report.total.deduction, { symbol: true })}</Money>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
