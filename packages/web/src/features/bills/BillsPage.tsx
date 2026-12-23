import { useCallback, useMemo, useState } from 'react';
import { LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Search } from 'lucide-react';
import { DataTable } from '@/components/ui/data-table';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { Button } from '@/components/ui/button';
import { fxQ, q } from '@/data/queries';
import type { BillSummary } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { useWriteLock } from '@/lib/write-lock';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { MoneyBar } from '@/features/customers/MoneyBar';
import { billSegments, inBillSegment, type BillSegment } from './bill-segments';
import { NewPurchaseMenu } from '@/features/expenses/ExpensesPage';
import { billStatus } from './pay-bills';
import { ApprovalChip } from '@/features/bill-approvals/ApprovalChip';
import { useApprovalStatuses } from '@/features/bill-approvals/hooks';

type Segment = BillSegment;

/** Bills (spec 4.6): Unpaid (Overdue / Due later) and Paid, then Payee, Due date, Bill amount, Open balance, Status. */
export function BillsPage() {
  const locked = useWriteLock();
  const bills = useQuery(q.bills());
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const [segment, setSegment] = useState<Segment | null>(null);
  const [search, setSearch] = useState('');
  const approvals = useApprovalStatuses();
  const [toApprove, setToApprove] = useState(false);
  /** Unposted bills waiting for approval (the "Pending approval" filter). */
  const isPendingApproval = useCallback(
    (b: BillSummary) => !b.open && approvals.get(b.id) === 'pending',
    [approvals],
  );
  const today = todayIso();
  const all = useMemo(() => bills.data ?? [], [bills.data]);
  const pendingCount = all.filter(isPendingApproval).length;

  const is = useMemo<Record<Segment, (b: BillSummary) => boolean>>(
    () => ({
      overdue: (b) => inBillSegment.overdue(b, today),
      open: (b) => inBillSegment.open(b, today),
      paid: (b) => inBillSegment.paid(b, today),
    }),
    [today],
  );
  const fxSettings = useQuery(fxQ.settings()).data;
  const segments = billSegments(all, today, fxSettings);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter(
      (b) =>
        (!segment || is[segment](b)) &&
        (!toApprove || isPendingApproval(b)) &&
        (!s || b.vendorName.toLowerCase().includes(s) || b.billNo.toLowerCase().includes(s)),
    );
  }, [all, search, segment, is, toApprove, isPendingApproval]);

  const columns = useMemo<ColumnDef<BillSummary, unknown>[]>(
    () => [
      { id: 'payee', header: 'Payee', accessorFn: (b) => b.vendorName },
      { id: 'no', header: 'Bill no.', accessorFn: (b) => b.billNo },
      {
        id: 'due',
        header: 'Due date',
        accessorFn: (b) => b.dueDate,
        cell: ({ row: { original: b } }) => <span className="num">{formatDate(b.dueDate)}</span>,
      },
      {
        id: 'amount',
        header: 'Bill amount',
        accessorFn: (b) => b.total,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: b } }) => <Money>{formatMoney(b.total, { symbol: true })}</Money>,
      },
      {
        id: 'balance',
        header: 'Open balance',
        accessorFn: (b) => b.balance,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: b } }) => <Money>{formatMoney(b.balance, { symbol: true })}</Money>,
      },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (b) => {
          const approval = b.open ? null : approvals.get(b.id);
          if (approval === 'pending') return 'Pending approval';
          if (approval === 'rejected') return 'Rejected';
          return billStatus(b, today).label;
        },
        cell: ({ row: { original: b } }) => {
          const approval = b.open ? null : approvals.get(b.id);
          if (approval === 'pending' || approval === 'rejected') return <ApprovalChip status={approval} />;
          const st = billStatus(b, today);
          return <Badge tone={st.tone}>{st.label}</Badge>;
        },
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: b } }) =>
          b.balance > 0 && !locked ? (
            <Link
              to="/pay-bills"
              search={{ billId: b.id }}
              className="text-sm font-medium text-primary hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              Make payment
            </Link>
          ) : (
            <Link
              to="/bills/$id"
              params={{ id: b.id }}
              className="text-sm font-medium text-primary hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              View/Edit
            </Link>
          ),
      },
    ],
    [today, approvals, locked],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Bills {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <div className="flex gap-2">
          <Button onClick={() => void navigate({ to: '/pay-bills' })}>Pay bills</Button>
          <NewPurchaseMenu />
        </div>
      </div>
      {bills.isError ? (
        <LoadError className="mt-6" error={bills.error} onRetry={() => void bills.refetch()} />
      ) : bills.isPending ? (
        <Loading label="Loading bills…" />
      ) : (
        <>
          <MoneyBar className="mt-4" segments={segments} active={segment} onSelect={setSegment} />
          <div className="mt-4 flex items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search bills</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by payee or bill no."
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            {pendingCount || toApprove ? (
              <Button size="sm" aria-pressed={toApprove} onClick={() => setToApprove((x) => !x)}>
                {toApprove ? 'Show all bills' : `Bills to approve (${pendingCount})`}
              </Button>
            ) : null}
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
                <p className="font-medium">No bills yet</p>
                <p className="mt-1 text-sm text-muted">Enter bills from vendors to track what you owe.</p>
                <Button
                  variant="primary"
                  className="mt-4"
                  onClick={() => void navigate({ to: '/bills/new' })}
                >
                  Add bill
                </Button>
              </div>
            ) : (
              <DataTable
                ariaLabel="Bills"
                caps={[{ loaded: bills.data?.length ?? 0, cap: LIST_LIMIT, noun: 'bills' }]}
                data={rows}
                columns={columns}
                getRowId={(b) => b.id}
                onRowClick={(b) => void navigate({ to: '/bills/$id', params: { id: b.id } })}
                emptyMessage="No bills match this view."
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
