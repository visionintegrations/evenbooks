import { useMemo, useState } from 'react';
import { LIST_LIMIT } from '@/data/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { sds, type EstimateSummary } from '@/data/sales-docs';
import { SALES_DOC_KEYS, sq } from '@/data/sales-docs-queries';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';
import { canInvoice, canShareLink, estimateStatus, statusChoices } from './estimate-status';
import { ProgressInvoiceDialog } from './ProgressInvoiceDialog';
import { AcceptLinkDialog } from './AcceptLinkDialog';

/** Estimates list (spec 4.5 sales lists): Date, No., Customer, Amount, Status, Expiration, Action. */
export function EstimatesPage() {
  const locked = useWriteLock();
  const modules = useQuery(sq.modules());
  const estimates = useQuery({ ...sq.estimates(), enabled: modules.data?.estimates === true });
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [invoicing, setInvoicing] = useState<EstimateSummary | null>(null);
  const [sharing, setSharing] = useState<EstimateSummary | null>(null);
  const today = todayIso();

  const refresh = () =>
    Promise.all(SALES_DOC_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      await refresh();
      toast(done);
    } catch (err) {
      toast(errorMessage(err), 'info');
    }
  };

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (estimates.data ?? []).filter(
      (e) => !s || e.estimateNo.toLowerCase().includes(s) || e.customerName.toLowerCase().includes(s),
    );
  }, [estimates.data, search]);

  const columns = useMemo<ColumnDef<EstimateSummary, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (e) => e.estimateDate,
        cell: ({ row: { original: e } }) => <span className="num">{formatDate(e.estimateDate)}</span>,
      },
      { id: 'no', header: 'No.', accessorFn: (e) => e.estimateNo },
      { id: 'customer', header: 'Customer', accessorFn: (e) => e.customerName },
      {
        id: 'amount',
        header: 'Amount',
        accessorFn: (e) => e.total,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: e } }) => <Money>{formatMoney(e.total, { symbol: true })}</Money>,
      },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (e) => estimateStatus(e, today).label,
        cell: ({ row: { original: e } }) => {
          const st = estimateStatus(e, today);
          return <Badge tone={st.tone}>{st.label}</Badge>;
        },
      },
      {
        id: 'expiration',
        header: 'Expiration',
        accessorFn: (e) => e.expirationDate,
        cell: ({ row: { original: e } }) => <span className="num">{formatDate(e.expirationDate)}</span>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '170px' },
        cell: ({ row: { original: e } }) => (
          <div className="inline-flex items-center justify-end" onClick={(ev) => ev.stopPropagation()}>
            {canInvoice(e.status) ? (
              <button
                hidden={locked}
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={() => setInvoicing(e)}
              >
                Create invoice
              </button>
            ) : (
              <button
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={() => void navigate({ to: '/estimates/$id', params: { id: e.id } })}
              >
                View/Edit
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                aria-label={`More actions for estimate ${e.estimateNo}`}
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => void navigate({ to: '/estimates/$id', params: { id: e.id } })}
                >
                  View/Edit
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!canShareLink(e.status)} onSelect={() => setSharing(e)}>
                  Share acceptance link
                </DropdownMenuItem>
                {statusChoices(e.status).map((c) => (
                  <DropdownMenuItem
                    key={c.value}
                    onSelect={() =>
                      void act(
                        () => sds().updateEstimateStatus(e.id, { status: c.value }),
                        `Estimate ${e.estimateNo} marked ${c.label.toLowerCase()}.`,
                      )
                    }
                  >
                    Mark as {c.label.toLowerCase()}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  onSelect={() => {
                    if (window.confirm(`Delete estimate ${e.estimateNo}?`))
                      void act(() => sds().deleteEstimate(e.id), `Estimate ${e.estimateNo} deleted.`);
                  }}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigate, today, locked],
  );

  const body = () => {
    if (modules.isError)
      return <LoadError className="mt-6" error={modules.error} onRetry={() => void modules.refetch()} />;
    if (modules.isPending) return <Loading label="Loading estimates…" />;
    if (!modules.data.estimates)
      return (
        <p className="mt-6 rounded-md border border-border bg-surface px-6 py-10 text-center text-sm text-muted">
          Estimates are not available on this server yet.
        </p>
      );
    if (estimates.isError)
      return <LoadError className="mt-6" error={estimates.error} onRetry={() => void estimates.refetch()} />;
    if (estimates.isPending) return <Loading label="Loading estimates…" />;
    if (estimates.data.length === 0)
      return (
        <div className="mt-4 rounded-md border border-border bg-surface px-6 py-12 text-center">
          <p className="font-medium">No estimates yet</p>
          <p className="mt-1 text-sm text-muted">Send a customer a quote, then turn it into an invoice.</p>
          <Button variant="primary" className="mt-4" onClick={() => void navigate({ to: '/estimates/new' })}>
            Create estimate
          </Button>
        </div>
      );
    return (
      <>
        <div className="mt-4">
          <label className="relative inline-block">
            <span className="sr-only">Search estimates</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by number or customer"
              className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
            />
          </label>
        </div>
        <div className="mt-3">
          <DataTable
            ariaLabel="Estimates"
            caps={[{ loaded: estimates.data?.length ?? 0, cap: LIST_LIMIT, noun: 'estimates' }]}
            data={rows}
            columns={columns}
            getRowId={(e) => e.id}
            onRowClick={(e) => void navigate({ to: '/estimates/$id', params: { id: e.id } })}
            emptyMessage="No estimates match this search."
          />
        </div>
      </>
    );
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Estimates</h1>
        {modules.data?.estimates ? (
          <Button variant="primary" onClick={() => void navigate({ to: '/estimates/new' })}>
            Create estimate
          </Button>
        ) : null}
      </div>
      {body()}
      {invoicing ? (
        <ProgressInvoiceDialog
          estimateId={invoicing.id}
          estimateNo={invoicing.estimateNo}
          onClose={() => setInvoicing(null)}
        />
      ) : null}
      {sharing ? (
        <AcceptLinkDialog
          estimateId={sharing.id}
          estimateNo={sharing.estimateNo}
          onClose={() => setSharing(null)}
        />
      ) : null}
    </div>
  );
}
