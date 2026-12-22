/** Reconciliation report (spec 5.3): summary, then cleared and uncleared detail. Printable. */
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { bq } from '@/data/banking/queries';
import type { ReconcileReport } from '@/data/banking/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney, type Cents } from '@/lib/money';
import { sideLabels } from './reconcile-math';

type DetailKey = keyof ReconcileReport['details'];

const money = (c: Cents | null) => (c === null ? '—' : formatMoney(c, { symbol: true }));

export function ReconcileReportPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const sample = useIsSampleData();
  const report = useQuery(bq.report(id));
  const r = report.data;
  const labels = sideLabels(r?.accountType ?? 'bank');

  return (
    <div className="mx-auto max-w-[960px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link to="/reconcile/history" className="text-sm font-medium text-primary hover:underline">
          Back to history
        </Link>
        <Button onClick={() => window.print()}>
          <Printer /> Print
        </Button>
      </div>
      {report.isError ? (
        <LoadError error={report.error} onRetry={() => void report.refetch()} className="mt-4" />
      ) : !r ? (
        <Loading />
      ) : (
        <article className="mt-4 rounded-md border border-border bg-surface p-6">
          <header className="text-center">
            <h1 className="text-xl font-semibold">
              {r.accountName}, Period Ending {formatDate(r.endDate)}
            </h1>
            <p className="text-sm text-muted">Reconciliation report</p>
            <p className="mt-1 text-xs text-muted">
              Statement period {formatDate(r.startDate)} to {formatDate(r.endDate)}
              {r.status === 'reconciled' ? null : ` · ${r.status === 'voided' ? 'Undone' : 'In progress'}`}
              {sample ? (
                <Badge tone="warning" className="ml-2">
                  Sample data
                </Badge>
              ) : null}
            </p>
          </header>

          <section aria-label="Summary" className="mt-6">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Summary</h2>
            <dl className="divide-y divide-border text-sm">
              <Line label="Statement beginning balance" value={money(r.beginningBalance)} />
              <Line
                label={`${labels.paymentsCleared} (${r.paymentsCleared.count})`}
                value={money(r.paymentsCleared.total)}
              />
              <Line
                label={`${labels.depositsCleared} (${r.depositsCleared.count})`}
                value={money(r.depositsCleared.total)}
              />
              <Line label="Statement ending balance" value={money(r.statementEndingBalance)} strong />
              <Line label="Cleared balance" value={money(r.clearedBalance)} />
              <Line label="Difference" value={money(r.difference)} />
              <Line
                label={`Uncleared transactions as of ${formatDate(r.endDate)} (${r.unclearedAsOf.count})`}
                value={money(r.unclearedAsOf.total)}
              />
              <Line
                label={`Register balance as of ${formatDate(r.endDate)}`}
                value={money(r.registerBalance)}
                strong
              />
              <Line
                label={`Uncleared transactions after ${formatDate(r.endDate)} (${r.unclearedAfter.count})`}
                value={money(r.unclearedAfter.total)}
              />
            </dl>
          </section>

          <section aria-label="Details" className="mt-8 space-y-6">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Details</h2>
            <DetailList title={labels.paymentsCleared} k="paymentsCleared" r={r} />
            <DetailList title={labels.depositsCleared} k="depositsCleared" r={r} />
            <DetailList
              title={`Uncleared transactions as of ${formatDate(r.endDate)}`}
              k="unclearedAsOf"
              r={r}
            />
            <DetailList
              title={`Uncleared transactions after ${formatDate(r.endDate)}`}
              k="unclearedAfter"
              r={r}
            />
          </section>
        </article>
      )}
    </div>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between py-1.5 ${strong ? 'font-semibold' : ''}`}>
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}

function DetailList({ title, k, r }: { title: string; k: DetailKey; r: ReconcileReport }) {
  const rows = r.details[k];
  const total = rows.reduce((s, x) => s + x.amount, 0);
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">None</p>
      ) : (
        <table className="w-full border-collapse text-sm" aria-label={title}>
          <thead>
            <tr className="border-b border-border text-xs uppercase tracking-wide text-muted">
              <th scope="col" className="py-1 text-left">
                Date
              </th>
              <th scope="col" className="text-left">
                Type
              </th>
              <th scope="col" className="text-left">
                Ref no.
              </th>
              <th scope="col" className="text-left">
                Payee / Memo
              </th>
              <th scope="col" className="text-right">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x, i) => (
              <tr key={i} className="border-b border-border/60">
                <td className="num py-1">{formatDate(x.date)}</td>
                <td>{x.type}</td>
                <td>{x.refNo}</td>
                <td>{x.memo}</td>
                <td className="num text-right">{formatMoney(x.amount)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td colSpan={4} className="py-1">
                Total
              </td>
              <td className="num text-right">{formatMoney(total)}</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}
