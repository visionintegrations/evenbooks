import { useMemo, useState } from 'react';
import { LIST_LIMIT, PURCHASE_ORDER_LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown } from 'lucide-react';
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
import { useIsSampleData } from '@/data/use-sample-data';
import {
  billPaymentRow,
  billRow,
  expenseRow,
  filterTransactions,
  purchaseOrderRow,
  NO_FILTER,
  type TxnFilter,
  type TxnKind,
  type TxnRow,
} from '@/features/transactions/transaction-filters';
import { contactsOf, TxnToolbar } from '@/features/transactions/TxnToolbar';
import { useOpenTxn } from '@/features/transactions/use-open-txn';
import {
  foreignAmountColumn,
  HomeMoney,
  homeHeader,
  txnForeign,
  useTxnFx,
} from '@/features/transactions/fx-columns';
import { useWriteLock } from '@/lib/write-lock';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

/** "New transaction ▾" (spec 4.6): the purchase forms that are built. */
export function NewPurchaseMenu() {
  const navigate = useNavigate();
  const poEnabled = useQuery(q.purchaseOrdersEnabled()).data === true;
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
        {poEnabled ? (
          <DropdownMenuItem onSelect={() => void navigate({ to: '/purchase-orders/new' })}>
            Purchase order
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const TYPES: { value: string; label: string; kinds: TxnKind[] }[] = [
  { value: 'all', label: 'All transactions', kinds: [] },
  { value: 'expense', label: 'Expenses', kinds: ['expense'] },
  { value: 'bill', label: 'Bills', kinds: ['bill'] },
  { value: 'bill-payment', label: 'Bill payments', kinds: ['bill-payment'] },
  { value: 'purchase-order', label: 'Purchase orders', kinds: ['purchase-order'] },
];

const linkClass = 'text-sm font-medium text-primary hover:underline';

/**
 * Expense transactions (spec 4.6): expenses, bills and bill payments with Type, Status, Date and Payee filters.
 * Columns Date, Type, No., Payee, Category, Total, Status, Action.
 */
export function ExpensesPage() {
  const locked = useWriteLock();
  const expenses = useQuery(q.expenses());
  const bills = useQuery(q.bills());
  const billPayments = useQuery(q.billPayments());
  // M7-3c: purchase orders show as their own type (only when the engine has them).
  const poEnabled = useQuery(q.purchaseOrdersEnabled()).data === true;
  const purchaseOrders = useQuery({ ...q.purchaseOrders(), enabled: poEnabled });
  const navigate = useNavigate();
  const open = useOpenTxn();
  const sample = useIsSampleData();
  const [type, setType] = useState('all');
  const [filter, setFilter] = useState<TxnFilter>(NO_FILTER);
  const today = todayIso();

  // M8-FX slice 4: vendor currencies for bills and bill payments without their own `currency_code`.
  const vendors = useQuery({ ...q.vendors(), retry: false });
  const base = useMemo<TxnRow[]>(
    () => [
      ...(expenses.data ?? []).map(expenseRow),
      ...(bills.data ?? []).map((b) => billRow(b, today)),
      ...(billPayments.data ?? []).map(billPaymentRow),
      ...(poEnabled ? (purchaseOrders.data ?? []).map(purchaseOrderRow) : []),
    ],
    [expenses.data, bills.data, billPayments.data, purchaseOrders.data, poEnabled, today],
  );
  const { rows: all, fx, show: showForeign } = useTxnFx(base, vendors.data);
  const rows = useMemo(() => filterTransactions(all, filter, today), [all, filter, today]);

  const columns = useMemo<ColumnDef<TxnRow, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (r) => r.date,
        cell: ({ row: { original: r } }) => <span className="num">{formatDate(r.date)}</span>,
      },
      { id: 'type', meta: { filter: 'choice' }, header: 'Type', accessorFn: (r) => r.type },
      { id: 'no', header: 'No.', accessorFn: (r) => r.no },
      { id: 'payee', header: 'Payee', accessorFn: (r) => r.contactName },
      { id: 'category', header: 'Category', accessorFn: (r) => r.category },
      ...(showForeign ? [foreignAmountColumn(txnForeign)] : []),
      {
        id: 'total',
        header: homeHeader('Total', fx, showForeign),
        accessorFn: (r) => (r.fx ? r.fx.home : r.amount),
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: r } }) => (
          <div>
            {r.fx ? (
              <HomeMoney cents={r.fx.home} />
            ) : (
              <Money>{formatMoney(r.amount, { symbol: true })}</Money>
            )}
            {r.kind === 'bill' && r.balance > 0 && r.balance < r.amount ? (
              <div className="mt-0.5 text-xs text-muted">
                <span className="num">
                  {r.fx
                    ? r.fx.homeBalance === null
                      ? '—'
                      : formatMoney(r.fx.homeBalance, { symbol: true })
                    : formatMoney(r.balance, { symbol: true })}
                </span>{' '}
                open
              </div>
            ) : null}
          </div>
        ),
      },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (r) => r.status.label,
        cell: ({ row: { original: r } }) => <Badge tone={r.status.tone}>{r.status.label}</Badge>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: r } }) => {
          const stop = (e: React.MouseEvent) => e.stopPropagation();
          if (r.kind === 'purchase-order')
            return (
              <Link to="/purchase-orders/$id" params={{ id: r.id }} className={linkClass} onClick={stop}>
                View/Edit
              </Link>
            );
          if (r.kind === 'expense')
            return (
              <Link to="/expenses/$id" params={{ id: r.id }} className={linkClass} onClick={stop}>
                View/Edit
              </Link>
            );
          if (r.kind === 'bill')
            return r.balance > 0 && !locked ? (
              <Link to="/pay-bills" search={{ billId: r.id }} className={linkClass} onClick={stop}>
                Make payment
              </Link>
            ) : (
              <Link to="/bills/$id" params={{ id: r.id }} className={linkClass} onClick={stop}>
                View/Edit
              </Link>
            );
          return (
            <Link to="/vendors/$id" params={{ id: r.contactId }} className={linkClass} onClick={stop}>
              View
            </Link>
          );
        },
      },
    ],
    [showForeign, fx, locked],
  );

  const error = expenses.error ?? bills.error ?? billPayments.error;
  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Expense transactions {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <NewPurchaseMenu />
      </div>
      {error ? (
        <LoadError
          className="mt-6"
          error={error}
          onRetry={() => {
            void expenses.refetch();
            void bills.refetch();
            void billPayments.refetch();
          }}
        />
      ) : expenses.isPending || bills.isPending || billPayments.isPending ? (
        <Loading label="Loading expenses…" />
      ) : all.length === 0 ? (
        <div className="mt-4 rounded-md border border-border bg-surface px-6 py-12 text-center">
          <p className="font-medium">No expenses yet</p>
          <p className="mt-1 text-sm text-muted">Record money you spend so your books stay up to date.</p>
          <Button variant="primary" className="mt-4" onClick={() => void navigate({ to: '/expenses/new' })}>
            Record expense
          </Button>
        </div>
      ) : (
        <>
          <TxnToolbar
            filter={filter}
            onChange={(patch) => setFilter((f) => ({ ...f, ...patch }))}
            typeOptions={poEnabled ? TYPES : TYPES.filter((t) => t.value !== 'purchase-order')}
            typeValue={type}
            onType={(value) => {
              setType(value);
              setFilter((f) => ({ ...f, kinds: TYPES.find((t) => t.value === value)?.kinds ?? [] }));
            }}
            contactLabel="Payee"
            contacts={contactsOf(all)}
            searchPlaceholder="Search by payee, no. or category"
          />
          <div className="mt-3">
            <DataTable
              ariaLabel="Expense transactions"
              caps={[
                { loaded: expenses.data?.length ?? 0, cap: LIST_LIMIT, noun: 'expenses' },
                { loaded: bills.data?.length ?? 0, cap: LIST_LIMIT, noun: 'bills' },
                { loaded: billPayments.data?.length ?? 0, cap: LIST_LIMIT, noun: 'bill payments' },
                {
                  loaded: purchaseOrders.data?.length ?? 0,
                  cap: PURCHASE_ORDER_LIST_LIMIT,
                  noun: 'purchase orders',
                },
              ]}
              data={rows}
              columns={columns}
              getRowId={(r) => r.key}
              onRowClick={open}
              emptyMessage="No transactions match these filters."
            />
          </div>
        </>
      )}
    </div>
  );
}
