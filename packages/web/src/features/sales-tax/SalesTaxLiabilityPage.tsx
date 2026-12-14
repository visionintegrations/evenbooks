import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Input, Label, Select } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { ReportingMethod } from '@/data/types';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { SalesTaxHeader } from './SalesTaxHeader';

const money = (c: number) => formatMoney(c, { symbol: true });
const pct = (n: number) => `${Number(n.toFixed(4))}%`;

function yearStart(today: string) {
  return `${today.slice(0, 4)}-01-01`;
}

/** Sales tax liability report: collected, adjusted, paid and owed per agency for a date range. */
export function SalesTaxLiabilityPage() {
  const today = todayIso();
  const [fromDate, setFrom] = useState(yearStart(today));
  const [toDate, setTo] = useState(today);
  const [basis, setBasis] = useState<ReportingMethod>('accrual');
  const report = useQuery(q.salesTaxLiability({ fromDate, toDate, basis }));
  const r = report.data;

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <SalesTaxHeader />
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <div>
          <Label htmlFor="stl-from">From</Label>
          <Input id="stl-from" type="date" value={fromDate} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="stl-to">To</Label>
          <Input id="stl-to" type="date" value={toDate} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="stl-basis">Basis</Label>
          <Select id="stl-basis" value={basis} onChange={(e) => setBasis(e.target.value as ReportingMethod)}>
            <option value="accrual">Accrual</option>
            <option value="cash">Cash</option>
          </Select>
        </div>
      </div>

      {report.isError ? (
        <LoadError className="mt-6" error={report.error} onRetry={() => void report.refetch()} />
      ) : report.isPending || !r ? (
        <Loading label="Running report…" />
      ) : (
        <section
          className="mt-5 rounded-lg border border-border bg-surface p-5"
          aria-label="Sales tax liability report"
        >
          <header className="text-center">
            <h2 className="text-lg font-semibold">Sales Tax Liability Report</h2>
            <p className="text-sm text-muted">
              {r.fromDate ? formatDate(r.fromDate) : 'Beginning'} –{' '}
              {r.toDate ? formatDate(r.toDate) : 'Today'} · {r.basis === 'cash' ? 'Cash' : 'Accrual'} basis
            </p>
          </header>
          <table className="mt-4 w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
                <th className="py-2">Agency / rate</th>
                <th className="px-2 text-right">Collected</th>
                <th className="px-2 text-right">Adjustments</th>
                <th className="px-2 text-right">Payments</th>
                <th className="px-2 text-right">Owed</th>
              </tr>
            </thead>
            <tbody>
              {r.agencies.length === 0 && r.unassigned.owed === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-muted">
                    No sales tax in this date range.
                  </td>
                </tr>
              ) : null}
              {r.agencies.map((a) => (
                <Fragment key={a.agencyId}>
                  <tr className="border-b border-border font-medium">
                    <td className="py-1.5">{a.agencyName}</td>
                    <td className="num px-2 text-right">{money(a.collected)}</td>
                    <td className="num px-2 text-right">{money(a.adjusted)}</td>
                    <td className="num px-2 text-right">{money(a.paid)}</td>
                    <td className="num px-2 text-right">{money(a.owed)}</td>
                  </tr>
                  {a.rates.map((line) => (
                    <tr key={line.taxRateId} className="border-b border-border text-muted">
                      <td className="py-1 pl-6">
                        {line.name} ({pct(line.rate)})
                      </td>
                      <td className="num px-2 text-right">{money(line.collected)}</td>
                      <td colSpan={3} />
                    </tr>
                  ))}
                </Fragment>
              ))}
              {r.unassigned.owed !== 0 || r.unassigned.collected !== 0 ? (
                <tr className="border-b border-border">
                  <td className="py-1.5">
                    No agency
                    <span className="block text-xs text-muted">
                      Rates not assigned to an agency, and other tax entries.
                    </span>
                  </td>
                  <td className="num px-2 text-right">{money(r.unassigned.collected)}</td>
                  <td />
                  <td />
                  <td className="num px-2 text-right">{money(r.unassigned.owed)}</td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-fg font-semibold">
                <td className="py-2">Total</td>
                <td className="num px-2 text-right">{money(r.totals.collected)}</td>
                <td className="num px-2 text-right">{money(r.totals.adjusted)}</td>
                <td className="num px-2 text-right">{money(r.totals.paid)}</td>
                <td className="num px-2 text-right" data-testid="liability-total-owed">
                  {money(r.totals.owed)}
                </td>
              </tr>
            </tfoot>
          </table>
          {r.purchaseTax !== null ? (
            <dl className="mt-4 grid max-w-md grid-cols-[1fr_auto] gap-y-1 text-sm">
              <dt>Tax on purchases (bills and vendor credits)</dt>
              <dd className="num text-right">{money(r.purchaseTax)}</dd>
              {r.ledgerBalance !== null ? (
                <>
                  <dt>Sales tax payable balance</dt>
                  <dd className="num text-right">{money(r.ledgerBalance)}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
          <p className="mt-3 text-xs text-muted">
            Tax on purchases is not taken off what agencies are owed; it is shown so the totals tie to the
            ledger.
          </p>
        </section>
      )}
    </div>
  );
}
