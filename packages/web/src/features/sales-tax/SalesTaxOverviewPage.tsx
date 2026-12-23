import { useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { TaxAgency, TaxPeriod } from '@/data/types';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { AgencyDialog, FileReturnDialog, TaxAdjustmentDialog, TaxPaymentDialog } from './SalesTaxDialogs';
import { SalesTaxHeader } from './SalesTaxHeader';
import { useSalesTaxAbilities } from './use-sales-tax-abilities';
import {
  currentPeriod,
  estimatedDueDate,
  FREQUENCY_LABEL,
  isSalesTaxDisabled,
  periodLabel,
  periodStatus,
  STATUS_LABEL,
  paymentDefaultPeriod,
  STATUS_TONE,
  totalOwed,
  type PeriodStatus,
} from './sales-tax-logic';
import { AppName } from '@/components/brand/AppName';
import { useWriteLock } from '@/lib/write-lock';

interface Row {
  agency: TaxAgency;
  periods: TaxPeriod[];
  period: TaxPeriod | null;
  status: PeriodStatus | null;
  loading: boolean;
  failed: boolean;
}

type AgencyDialogState = { kind: 'agency'; agency: TaxAgency | null };
type RowDialogState = { kind: 'payment' | 'adjustment' | 'file'; row: Row };
type Dialogs = AgencyDialogState | RowDialogState | null;

const money = (c: number) => formatMoney(c, { symbol: true });

/** Sales tax overview (Taxes → Sales tax): what each agency is owed for its current period, and what to do next. */
export function SalesTaxOverviewPage() {
  const locked = useWriteLock();
  const agencies = useQuery(q.taxAgencies());
  const can = useSalesTaxAbilities();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [matching, setMatching] = useState<string[] | null>(null);
  const today = todayIso();

  const list = useMemo(
    () => (agencies.data ?? []).filter((a) => showInactive || a.active),
    [agencies.data, showInactive],
  );
  const periodQueries = useQueries({ queries: list.map((a) => q.taxPeriods(a.id)) });
  const rows: Row[] = list.map((agency, i) => {
    const pq = periodQueries[i];
    const periods = pq?.data?.periods ?? [];
    const period = currentPeriod(periods, today);
    return {
      agency,
      periods,
      period,
      status: period ? periodStatus(period, today) : null,
      loading: Boolean(pq?.isPending),
      failed: Boolean(pq?.isError),
    };
  });
  // Every period's owed amount from the engine (filed-but-unpaid included), summed in integer cents.
  // With column filters set, the total covers the agencies they match.
  const counted = matching ? rows.filter((r) => matching.includes(r.agency.id)) : rows;
  const owed = totalOwed(counted.map((r) => r.periods));

  const viewReturn = (r: Row) =>
    void navigate({
      to: '/sales-tax/agencies/$agencyId',
      params: { agencyId: r.agency.id },
      search: r.period ? { period: r.period.periodStart } : {},
    });

  const columns: ColumnDef<Row, unknown>[] = [
    {
      id: 'agency',
      header: 'Agency',
      accessorFn: (r) => r.agency.name,
      cell: ({ row: { original: r } }) => (
        <div>
          <Link
            to="/sales-tax/agencies/$agencyId"
            params={{ agencyId: r.agency.id }}
            className="font-medium text-primary hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {r.agency.name}
          </Link>
          <p className="text-xs text-muted">
            Files {FREQUENCY_LABEL[r.agency.filingFrequency].toLowerCase()}
            {r.agency.active ? '' : ' · inactive'}
          </p>
        </div>
      ),
    },
    {
      id: 'period',
      header: 'Period',
      accessorFn: (r) => r.period?.periodStart ?? '',
      cell: ({ row: { original: r } }) =>
        r.loading ? (
          <span className="text-muted">Loading…</span>
        ) : r.failed ? (
          <span className="text-danger">Couldn’t load</span>
        ) : r.period ? (
          <span className="num">{periodLabel(r.period)}</span>
        ) : (
          <span className="text-muted">Starts {formatDate(r.agency.startDate)}</span>
        ),
    },
    {
      id: 'owed',
      header: 'Amount owed',
      accessorFn: (r) => r.period?.owed ?? 0,
      meta: { filterValue: (r) => r.period?.owed ?? null, align: 'right', width: '140px' },
      cell: ({ row: { original: r } }) => <Money>{r.period ? money(r.period.owed) : '—'}</Money>,
    },
    {
      id: 'due',
      header: 'Due (estimate)',
      accessorFn: (r) => (r.period ? estimatedDueDate(r.period.periodEnd) : ''),
      meta: {
        filterValue: (r) => (r.period && !r.period.filed ? estimatedDueDate(r.period.periodEnd) : null),
        width: '130px',
      },
      cell: ({ row: { original: r } }) => (
        <span className="num">
          {r.period && !r.period.filed ? formatDate(estimatedDueDate(r.period.periodEnd)) : '—'}
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      accessorFn: (r) => (r.status ? STATUS_LABEL[r.status] : ''),
      meta: { filter: 'choice', width: '110px' },
      cell: ({ row: { original: r } }) =>
        r.status ? <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge> : null,
    },
    {
      id: 'action',
      header: 'Action',
      enableSorting: false,
      meta: { align: 'right', width: '170px' },
      cell: ({ row: { original: r } }) => {
        const fileable = r.period && !r.period.filed && r.status !== 'upcoming' && can.file;
        return (
          <div className="inline-flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
            {fileable ? (
              <button
                hidden={locked}
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={() => setDialog({ kind: 'file', row: r })}
              >
                File return
              </button>
            ) : (
              <button
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={() => viewReturn(r)}
              >
                View return
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                aria-label={`More actions for ${r.agency.name}`}
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => viewReturn(r)}>View returns</DropdownMenuItem>
                {can.pay ? (
                  <DropdownMenuItem
                    disabled={!r.agency.active || r.loading}
                    onSelect={() => setDialog({ kind: 'payment', row: r })}
                  >
                    Record tax payment
                  </DropdownMenuItem>
                ) : null}
                {can.adjust ? (
                  <DropdownMenuItem
                    disabled={!r.agency.active || r.loading}
                    onSelect={() => setDialog({ kind: 'adjustment', row: r })}
                  >
                    Record adjustment
                  </DropdownMenuItem>
                ) : null}
                {can.edit ? (
                  <DropdownMenuItem onSelect={() => setDialog({ kind: 'agency', agency: r.agency })}>
                    Edit agency
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    },
  ];

  const addAgency = can.create ? (
    <Button variant="primary" onClick={() => setDialog({ kind: 'agency', agency: null })}>
      Add agency
    </Button>
  ) : null;

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <SalesTaxHeader actions={addAgency} />
      {agencies.isError ? (
        isSalesTaxDisabled(agencies.error) ? (
          <div className="mt-6 rounded-md border border-border bg-surface px-6 py-10 text-center">
            <p className="font-medium">Sales tax is switched off for this company</p>
            <p className="mt-1 text-sm text-muted">Turn on sales tax in settings, then come back here.</p>
          </div>
        ) : (
          <LoadError className="mt-6" error={agencies.error} onRetry={() => void agencies.refetch()} />
        )
      ) : agencies.isPending ? (
        <Loading label="Loading agencies…" />
      ) : (agencies.data ?? []).length === 0 ? (
        <div className="mt-6 rounded-md border border-border bg-surface px-6 py-12 text-center">
          <p className="font-medium">No tax agencies yet</p>
          <p className="mt-1 text-sm text-muted">
            Add each agency you collect sales tax for. <AppName /> then works out what you owe each period.
          </p>
          {addAgency ? <div className="mt-4">{addAgency}</div> : null}
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-4">
            <div className="rounded-md border border-border bg-surface px-4 py-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                Total owed{matching ? ' (matching agencies)' : ''}
              </p>
              <p className="num text-xl font-semibold" data-testid="sales-tax-owed">
                {money(owed)}
              </p>
              <p className="text-xs text-muted">All periods, including filed returns not yet paid</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
              />
              Show inactive agencies
            </label>
          </div>
          <p className="mt-2 text-xs text-muted">
            Due dates are estimates (the 20th of the month after the period ends). Check each agency’s own
            deadline.
          </p>
          <div className="mt-3">
            <DataTable
              ariaLabel="Tax agencies"
              data={rows}
              columns={columns}
              getRowId={(r) => r.agency.id}
              onFilteredIds={setMatching}
              onRowClick={viewReturn}
              emptyMessage="No agencies match this view."
            />
          </div>
        </>
      )}

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        {dialog?.kind === 'agency' ? (
          <AgencyDialog agency={dialog.agency} onDone={() => setDialog(null)} />
        ) : dialog?.kind === 'payment' ? (
          <TaxPaymentDialog
            agency={dialog.row.agency}
            periods={dialog.row.periods}
            periodStart={paymentDefaultPeriod(dialog.row.periods, today)?.periodStart}
            onDone={() => setDialog(null)}
          />
        ) : dialog?.kind === 'adjustment' ? (
          <TaxAdjustmentDialog
            agency={dialog.row.agency}
            periods={dialog.row.periods}
            periodStart={
              dialog.row.period && !dialog.row.period.filed ? dialog.row.period.periodStart : undefined
            }
            onDone={() => setDialog(null)}
          />
        ) : dialog?.kind === 'file' && dialog.row.period ? (
          <FileReturnDialog
            agency={dialog.row.agency}
            period={dialog.row.period}
            onDone={() => setDialog(null)}
          />
        ) : null}
      </Dialog>
    </div>
  );
}
