import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { TaxAgency, TaxPeriod } from '@/data/types';
import { formatDate, localDateOf, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { AgencyDialog, FileReturnDialog, TaxAdjustmentDialog, TaxPaymentDialog } from './SalesTaxDialogs';
import { SalesTaxHeader } from './SalesTaxHeader';
import {
  currentPeriod,
  estimatedDueDate,
  FREQUENCY_LABEL,
  METHOD_LABEL,
  periodLabel,
  periodStatus,
  REASON_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
} from './sales-tax-logic';

const route = getRouteApi('/app/sales-tax/agencies/$agencyId');
const money = (c: number) => formatMoney(c, { symbol: true });

type Dialogs = 'agency' | 'payment' | 'adjustment' | 'file' | 'unfile' | null;

/** One agency's filing periods, with the selected period's return. */
export function AgencyReturnsPage() {
  const { agencyId } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const agencies = useQuery(q.taxAgencies());
  const periods = useQuery(q.taxPeriods(agencyId));
  const abilities = useQuery(q.salesTaxAbilities());
  const [dialog, setDialog] = useState<Dialogs>(null);
  const today = todayIso();
  const agency = agencies.data?.find((a) => a.id === agencyId);
  const list = [...(periods.data?.periods ?? [])].sort((a, b) => b.periodStart.localeCompare(a.periodStart));
  const selected =
    list.find((p) => p.periodStart === search.period) ?? currentPeriod(periods.data?.periods ?? [], today);

  const select = (p: TaxPeriod) => void navigate({ search: { period: p.periodStart }, replace: true });
  // Pin the period before acting on it, so the panel stays on it after filing (the default moves to the next one).
  const act = (d: Dialogs) => {
    if (selected && search.period !== selected.periodStart) select(selected);
    setDialog(d);
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <SalesTaxHeader
        actions={
          agency && abilities.data?.manage ? (
            <Button onClick={() => setDialog('agency')}>Edit agency</Button>
          ) : null
        }
      >
        <p className="mt-1 text-sm text-muted">
          <Link to="/sales-tax" className="text-primary hover:underline">
            Overview
          </Link>{' '}
          › {agency?.name ?? '…'}
          {agency
            ? ` · files ${FREQUENCY_LABEL[agency.filingFrequency].toLowerCase()} · ${METHOD_LABEL[agency.reportingMethod].toLowerCase()}`
            : ''}
        </p>
      </SalesTaxHeader>

      {agencies.isError || periods.isError ? (
        <LoadError
          className="mt-6"
          error={agencies.error ?? periods.error}
          onRetry={() => {
            void agencies.refetch();
            void periods.refetch();
          }}
        />
      ) : agencies.isPending || periods.isPending ? (
        <Loading label="Loading returns…" />
      ) : !agency ? (
        <p className="mt-6 text-sm text-muted">That agency no longer exists.</p>
      ) : (
        <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div>
            {list.length === 0 ? (
              <p className="rounded-md border border-border px-4 py-8 text-center text-sm text-muted">
                The first period starts {formatDate(agency.startDate)}.
              </p>
            ) : (
              <table className="w-full border-collapse text-sm" aria-label="Filing periods">
                <thead>
                  <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
                    <th className="py-2">Period</th>
                    <th className="px-2 text-right">Collected</th>
                    <th className="px-2 text-right">Adjustments</th>
                    <th className="px-2 text-right">Payments</th>
                    <th className="px-2 text-right">Owed</th>
                    <th className="px-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => {
                    const status = periodStatus(p, today);
                    const isSel = selected?.periodStart === p.periodStart;
                    return (
                      <tr
                        key={p.periodStart}
                        className={cn(
                          'cursor-pointer border-b border-border hover:bg-surface-hover',
                          isSel && 'bg-primary-soft',
                        )}
                        onClick={() => select(p)}
                        aria-selected={isSel}
                      >
                        <td className="py-1.5">
                          <button type="button" className="num text-left" onClick={() => select(p)}>
                            {periodLabel(p)}
                          </button>
                        </td>
                        <td className="num px-2 text-right">{money(p.collected)}</td>
                        <td className="num px-2 text-right">{money(p.adjusted)}</td>
                        <td className="num px-2 text-right">{money(p.paid)}</td>
                        <td className="num px-2 text-right font-medium">{money(p.owed)}</td>
                        <td className="px-2">
                          <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {periods.data?.truncated ? (
              <p className="mt-2 text-xs text-muted">Only the most recent 120 periods are listed.</p>
            ) : null}
          </div>
          {selected ? <ReturnPanel agency={agency} period={selected} today={today} onAction={act} /> : null}
        </div>
      )}

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        {agency && dialog === 'agency' ? (
          <AgencyDialog agency={agency} onDone={() => setDialog(null)} />
        ) : agency && dialog === 'payment' ? (
          <TaxPaymentDialog
            agency={agency}
            periods={periods.data?.periods ?? []}
            periodStart={selected && !selected.filed ? selected.periodStart : undefined}
            onDone={() => setDialog(null)}
          />
        ) : agency && dialog === 'adjustment' ? (
          <TaxAdjustmentDialog
            agency={agency}
            periods={periods.data?.periods ?? []}
            periodStart={selected && !selected.filed ? selected.periodStart : undefined}
            onDone={() => setDialog(null)}
          />
        ) : agency && selected && (dialog === 'file' || dialog === 'unfile') ? (
          <FileReturnDialog
            agency={agency}
            period={selected}
            unfile={dialog === 'unfile'}
            onDone={() => setDialog(null)}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

function ReturnPanel({
  agency,
  period,
  today,
  onAction,
}: {
  agency: TaxAgency;
  period: TaxPeriod;
  today: string;
  onAction: (d: Dialogs) => void;
}) {
  const abilities = useQuery(q.salesTaxAbilities());
  const payments = useQuery(q.taxPayments());
  const can = abilities.data;
  const status = periodStatus(period, today);
  const docs = (payments.data ?? []).filter(
    (d) => d.agencyId === agency.id && d.periodStart === period.periodStart,
  );
  const frozen = period.filedAmounts;
  const changedSinceFiling = frozen !== null && frozen.owed !== period.owed;

  return (
    <aside className="rounded-lg border border-border bg-surface p-4" aria-label="Sales tax return">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Return</h2>
          <p className="num text-sm text-muted">{periodLabel(period)}</p>
        </div>
        <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
      </div>
      <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1.5 text-sm">
        <dt>Tax collected on sales</dt>
        <dd className="num text-right">{money(period.collected)}</dd>
        <dt>
          Tax paid on purchases
          <span className="block text-xs text-muted">Not split by agency yet; see the liability report.</span>
        </dt>
        <dd className="num text-right text-muted">—</dd>
        <dt>Adjustments</dt>
        <dd className="num text-right">{money(period.adjusted)}</dd>
        <dt>Payments made</dt>
        <dd className="num text-right">{money(-period.paid)}</dd>
        <dt className="border-t border-border pt-1.5 font-semibold">Net owed</dt>
        <dd className="num border-t border-border pt-1.5 text-right font-semibold" data-testid="return-owed">
          {money(period.owed)}
        </dd>
      </dl>
      {period.filed ? (
        <p className="mt-3 rounded-md bg-surface-hover px-3 py-2 text-xs">
          Filed{period.filedAt ? ` on ${formatDate(localDateOf(period.filedAt))}` : ''}
          {frozen ? ` with ${money(frozen.owed)} owed` : ''}.
          {changedSinceFiling ? ' Payments made since then change the current amount owed.' : ''}
        </p>
      ) : (
        <p className="mt-3 text-xs text-muted">
          {status === 'upcoming'
            ? 'This period is still running. File it once it ends.'
            : `Estimated due date ${formatDate(estimatedDueDate(period.periodEnd))}. Check the agency’s own deadline.`}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {can?.file && !period.filed ? (
          <Button variant="primary" disabled={status === 'upcoming'} onClick={() => onAction('file')}>
            File return
          </Button>
        ) : null}
        {can?.file && period.filed ? <Button onClick={() => onAction('unfile')}>Reopen return</Button> : null}
        {can?.pay ? (
          <Button disabled={!agency.active || period.filed} onClick={() => onAction('payment')}>
            Record tax payment
          </Button>
        ) : null}
        {can?.adjust ? (
          <Button disabled={!agency.active || period.filed} onClick={() => onAction('adjustment')}>
            Record adjustment
          </Button>
        ) : null}
      </div>
      {period.filed && (can?.pay || can?.adjust) ? (
        <p className="mt-2 text-xs text-muted">
          A filed period is locked. Reopen it, or record changes in the next period.
        </p>
      ) : null}

      <h3 className="mt-5 text-sm font-semibold">Payments and adjustments</h3>
      {docs.length === 0 ? (
        <p className="mt-1 text-xs text-muted">None for this period.</p>
      ) : (
        <ul className="mt-1 divide-y divide-border text-sm">
          {docs.map((d) => (
            <li
              key={d.id}
              className={cn('flex justify-between py-1.5', d.voided && 'text-muted line-through')}
            >
              <span>
                {formatDate(d.date)} ·{' '}
                {d.type === 'payment' ? 'Payment' : d.reason ? REASON_LABEL[d.reason] : 'Adjustment'}
                {d.voided ? ' (voided)' : ''}
              </span>
              <span className="num">{money(d.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
