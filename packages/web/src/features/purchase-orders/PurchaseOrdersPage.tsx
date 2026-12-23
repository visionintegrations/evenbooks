import { useMemo, useState } from 'react';
import { PURCHASE_ORDER_LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { PurchaseOrderDetail } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';

/** Open/Closed badge of a purchase order. */
export function PoStatusBadge({ status }: { status: 'open' | 'closed' }) {
  return <Badge tone={status === 'open' ? 'info' : 'neutral'}>{status === 'open' ? 'Open' : 'Closed'}</Badge>;
}

/** Purchase orders (M7-3c): Date, No., Vendor, Status, Total, with an Open / Closed / All filter. */
export function PurchaseOrdersPage() {
  const locked = useWriteLock();
  const enabled = useQuery(q.purchaseOrdersEnabled());
  const orders = useQuery({ ...q.purchaseOrders(), enabled: enabled.data === true });
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const [status, setStatus] = useState<'all' | 'open' | 'closed'>('all');
  const rows = useMemo(
    () => (orders.data ?? []).filter((po) => status === 'all' || po.status === status),
    [orders.data, status],
  );

  const columns = useMemo<ColumnDef<PurchaseOrderDetail, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (po) => po.poDate,
        cell: ({ row: { original: po } }) => <span className="num">{formatDate(po.poDate)}</span>,
      },
      { id: 'no', header: 'No.', accessorFn: (po) => po.poNumber },
      { id: 'vendor', header: 'Vendor', accessorFn: (po) => po.vendorName },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (po) => (po.status === 'open' ? 'Open' : 'Closed'),
        cell: ({ row: { original: po } }) => <PoStatusBadge status={po.status} />,
      },
      {
        id: 'total',
        header: 'Total',
        accessorFn: (po) => po.total,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: po } }) => <Money>{formatMoney(po.total, { symbol: true })}</Money>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: po } }) =>
          po.status === 'open' ? (
            <Link
              hidden={locked}
              to="/bills/new"
              search={{ vendorId: po.vendorId }}
              className="text-sm font-medium text-primary hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              Create bill
            </Link>
          ) : (
            <Link
              to="/purchase-orders/$id"
              params={{ id: po.id }}
              className="text-sm font-medium text-primary hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              View/Edit
            </Link>
          ),
      },
    ],
    [locked],
  );

  const error = enabled.error ?? orders.error;
  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Purchase orders {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {enabled.data ? (
          <Button variant="primary" onClick={() => void navigate({ to: '/purchase-orders/new' })}>
            New purchase order
          </Button>
        ) : null}
      </div>
      {error ? (
        <LoadError
          className="mt-6"
          error={error}
          onRetry={() => {
            void enabled.refetch();
            void orders.refetch();
          }}
        />
      ) : enabled.isPending || (enabled.data && orders.isPending) ? (
        <Loading label="Loading purchase orders…" />
      ) : !enabled.data ? (
        <div className="mt-4 rounded-md border border-border bg-surface px-6 py-12 text-center">
          <p className="font-medium">Purchase orders are not available on this server yet</p>
          <p className="mt-1 text-sm text-muted">They arrive with the purchase orders module.</p>
        </div>
      ) : (orders.data ?? []).length === 0 ? (
        <div className="mt-4 rounded-md border border-border bg-surface px-6 py-12 text-center">
          <p className="font-medium">No purchase orders yet</p>
          <p className="mt-1 text-sm text-muted">
            Send vendors an order first, then receive it on a bill or expense when the goods arrive.
          </p>
          <Button
            variant="primary"
            className="mt-4"
            onClick={() => void navigate({ to: '/purchase-orders/new' })}
          >
            New purchase order
          </Button>
        </div>
      ) : (
        <>
          <div className="mt-4 flex items-center gap-2">
            <label className="text-sm text-muted" htmlFor="po-status-filter">
              Status
            </label>
            <Select
              id="po-status-filter"
              className="w-40"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="all">All</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </Select>
          </div>
          <div className="mt-3">
            <DataTable
              ariaLabel="Purchase orders"
              caps={[
                { loaded: orders.data?.length ?? 0, cap: PURCHASE_ORDER_LIST_LIMIT, noun: 'purchase orders' },
              ]}
              data={rows}
              columns={columns}
              getRowId={(po) => po.id}
              onRowClick={(po) => void navigate({ to: '/purchase-orders/$id', params: { id: po.id } })}
              emptyMessage="No purchase orders match this filter."
            />
          </div>
        </>
      )}
    </div>
  );
}
