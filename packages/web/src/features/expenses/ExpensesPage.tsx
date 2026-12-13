import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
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
import { q } from '@/data/queries';
import type { ExpenseSummary } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

/** "New transaction ▾" (spec 4.6): the purchase forms that are built. */
export function NewPurchaseMenu() {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="primary">
          New transaction <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void navigate({ to: '/bills/new' })}>Bill</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void navigate({ to: '/expenses/new' })}>Expense</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void navigate({ to: '/checks/new' })}>Check</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void navigate({ to: '/pay-bills' })}>Pay bills</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Expense transactions (spec 4.6): Date, Type, No., Payee, Category, Total, Action. */
export function ExpensesPage() {
  const expenses = useQuery(q.expenses());
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const [search, setSearch] = useState('');
  const all = useMemo(() => expenses.data ?? [], [expenses.data]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter(
      (e) =>
        !s ||
        e.payeeName.toLowerCase().includes(s) ||
        e.refNo.toLowerCase().includes(s) ||
        e.category.toLowerCase().includes(s),
    );
  }, [all, search]);

  const columns = useMemo<ColumnDef<ExpenseSummary, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (e) => e.paymentDate,
        cell: ({ row: { original: e } }) => <span className="num">{formatDate(e.paymentDate)}</span>,
      },
      { id: 'type', header: 'Type', accessorFn: () => 'Expense' },
      { id: 'no', header: 'No.', accessorFn: (e) => e.refNo },
      { id: 'payee', header: 'Payee', accessorFn: (e) => e.payeeName },
      { id: 'account', header: 'Payment account', accessorFn: (e) => e.paymentAccountName },
      { id: 'category', header: 'Category', accessorFn: (e) => e.category },
      {
        id: 'total',
        header: 'Total',
        accessorFn: (e) => e.total,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: e } }) => <Money>{formatMoney(e.total, { symbol: true })}</Money>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '120px' },
        cell: ({ row: { original: e } }) => (
          <Link
            to="/expenses/$id"
            params={{ id: e.id }}
            className="text-sm font-medium text-primary hover:underline"
            onClick={(ev) => ev.stopPropagation()}
          >
            View/Edit
          </Link>
        ),
      },
    ],
    [],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Expense transactions {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <NewPurchaseMenu />
      </div>
      {expenses.isError ? (
        <LoadError className="mt-6" error={expenses.error} onRetry={() => void expenses.refetch()} />
      ) : expenses.isPending ? (
        <Loading label="Loading expenses…" />
      ) : (
        <>
          <div className="mt-4 flex items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search expenses</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by payee, no. or category"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
          </div>
          <div className="mt-3">
            {all.length === 0 ? (
              <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
                <p className="font-medium">No expenses yet</p>
                <p className="mt-1 text-sm text-muted">
                  Record money you spend so your books stay up to date.
                </p>
                <Button
                  variant="primary"
                  className="mt-4"
                  onClick={() => void navigate({ to: '/expenses/new' })}
                >
                  Record expense
                </Button>
              </div>
            ) : (
              <DataTable
                ariaLabel="Expense transactions"
                data={rows}
                columns={columns}
                getRowId={(e) => e.id}
                onRowClick={(e) => void navigate({ to: '/expenses/$id', params: { id: e.id } })}
                emptyMessage="No expenses match this search."
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
