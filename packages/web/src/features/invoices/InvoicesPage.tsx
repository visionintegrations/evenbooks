import { useMemo, useState } from 'react';
import { LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router';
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
import { ListLimitNotice } from '@/components/ui/list-limit-notice';
import { fxQ, q } from '@/data/queries';
import type { InvoiceSummary } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { MoneyBar } from '@/features/customers/MoneyBar';
import { inSegment, invoiceSegments, type InvoiceSegment } from './invoice-segments';
import { invoiceStatus, viewedLabel } from './invoice-schema';
import { ShareLinkDialog, type ShareTarget } from '@/features/portal/ShareLinkDialog';
import { sendQueries } from '@/data/send';
import { sentLabel } from '@/features/send/use-send-print';

/** Invoices list (spec 4.5 "Invoices"): Unpaid bar (Overdue / Not due yet), Paid, then the table. */
export function InvoicesPage({ initialSegment = null }: { initialSegment?: InvoiceSegment | null } = {}) {
  const invoices = useQuery(q.invoices());
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const [segment, setSegment] = useState<InvoiceSegment | null>(initialSegment);
  const [search, setSearch] = useState('');
  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  const today = todayIso();
  // M7e: one views call for the invoices on the visible page (none in sample data).
  const [pageIds, setPageIds] = useState<string[]>([]);
  const views = useQuery({ ...q.invoiceViews(pageIds), enabled: pageIds.length > 0 && !sample });
  const viewById = useMemo(() => new Map((views.data ?? []).map((v) => [v.invoiceId, v])), [views.data]);

  const all = useMemo(() => invoices.data ?? [], [invoices.data]);
  // M8 P3: which invoices were emailed (Evenbooks sent-mail log; at most 500 per request).
  const sentIds = useMemo(() => (sample ? [] : all.slice(0, 500).map((i) => i.id)), [all, sample]);
  const sentQuery = useQuery(sendQueries.sentMails('invoice', sentIds));
  const sentById = useMemo(() => new Map((sentQuery.data ?? []).map((m) => [m.docId, m])), [sentQuery.data]);
  const fxSettings = useQuery(fxQ.settings()).data;
  const segments = invoiceSegments(all, today, fxSettings);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter(
      (i) =>
        (!segment || inSegment[segment](i, today)) &&
        (!s || i.invoiceNo.toLowerCase().includes(s) || i.customerName.toLowerCase().includes(s)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, search, segment]);

  const columns = useMemo<ColumnDef<InvoiceSummary, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (i) => i.invoiceDate,
        cell: ({ row: { original: i } }) => <span className="num">{formatDate(i.invoiceDate)}</span>,
      },
      { id: 'no', header: 'No.', accessorFn: (i) => i.invoiceNo },
      { id: 'customer', header: 'Customer', accessorFn: (i) => i.customerName },
      {
        id: 'amount',
        header: 'Amount',
        accessorFn: (i) => i.total,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: i } }) => <Money>{formatMoney(i.total, { symbol: true })}</Money>,
      },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (i) => invoiceStatus(i, today).label,
        cell: ({ row: { original: i } }) => {
          const st = invoiceStatus(i, today);
          const viewed = viewedLabel(i, viewById.get(i.id));
          return (
            <div>
              <Badge tone={st.tone}>{st.label}</Badge>
              {viewed ? (
                <div className="mt-0.5 text-xs text-muted" title={viewed.title} data-testid="invoice-viewed">
                  {viewed.line}
                </div>
              ) : null}
              {sentById.get(i.id) ? (
                <div className="mt-0.5 text-xs text-muted">{sentLabel(sentById.get(i.id)!.sentAt)}</div>
              ) : null}
              {i.paid > 0 && i.balance > 0 ? (
                <div className="mt-0.5 text-xs text-muted">
                  <span className="num">{formatMoney(i.balance, { symbol: true })}</span> open
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '170px' },
        cell: ({ row: { original: i } }) => (
          <div className="inline-flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
            {i.balance > 0 ? (
              <Link
                to="/receive-payment"
                search={{ customerId: i.customerId, invoiceId: i.id }}
                className="text-sm font-medium text-primary hover:underline"
              >
                Receive payment
              </Link>
            ) : (
              <Link
                to="/invoices/$id"
                params={{ id: i.id }}
                className="text-sm font-medium text-primary hover:underline"
              >
                View/Edit
              </Link>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                aria-label={`More actions for invoice ${i.invoiceNo}`}
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => void navigate({ to: '/invoices/$id', params: { id: i.id } })}
                >
                  View/Edit
                </DropdownMenuItem>
                {sample ? null : (
                  <DropdownMenuItem
                    onSelect={() => setSharing({ kind: 'invoice', id: i.id, label: i.invoiceNo })}
                  >
                    Share link
                  </DropdownMenuItem>
                )}
                {/* Extension point: Void arrives with A1; Print/Send with invoice email. */}
                <DropdownMenuItem disabled>Void</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [navigate, today, sample, viewById, sentById],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Invoices {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <Button variant="primary" onClick={() => void navigate({ to: '/invoices/new' })}>
          Create invoice
        </Button>
      </div>

      {sharing ? <ShareLinkDialog target={sharing} onClose={() => setSharing(null)} /> : null}
      {invoices.isError ? (
        <LoadError className="mt-6" error={invoices.error} onRetry={() => void invoices.refetch()} />
      ) : invoices.isPending ? (
        <Loading label="Loading invoices…" />
      ) : (
        <>
          <ListLimitNotice lists={['invoices']} />
          <MoneyBar className="mt-4" segments={segments} active={segment} onSelect={setSegment} />
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search invoices</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by number or customer"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            {segment ? (
              <button
                type="button"
                className="text-sm text-primary hover:underline"
                onClick={() => setSegment(null)}
              >
                Clear filter
              </button>
            ) : null}
          </div>
          <div className="mt-3">
            {all.length === 0 ? (
              <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
                <p className="font-medium">No invoices yet</p>
                <p className="mt-1 text-sm text-muted">
                  Create your first invoice to start tracking what customers owe.
                </p>
                <Button
                  variant="primary"
                  className="mt-4"
                  onClick={() => void navigate({ to: '/invoices/new' })}
                >
                  Create invoice
                </Button>
              </div>
            ) : (
              <DataTable
                ariaLabel="Invoices"
                caps={[{ loaded: invoices.data?.length ?? 0, cap: LIST_LIMIT, noun: 'invoices' }]}
                data={rows}
                columns={columns}
                getRowId={(i) => i.id}
                onPageRowIds={setPageIds}
                onRowClick={(i) => void navigate({ to: '/invoices/$id', params: { id: i.id } })}
                emptyMessage="No invoices match this view."
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

const invoicesRouteApi = getRouteApi('/app/invoices');

/** `/invoices?segment=overdue|notDue|paid` opens the list with that money-bar segment selected. */
export function InvoicesRoute() {
  const { segment } = invoicesRouteApi.useSearch();
  return <InvoicesPage key={segment ?? ''} initialSegment={segment ?? null} />;
}
