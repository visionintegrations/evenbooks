import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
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
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { fxQ, PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import {
  accountTree,
  accountTypeLabel,
  filterAccounts,
  type AccountRow,
  type AccountStatusFilter,
} from '@/lib/accounts';
import { formatMoney } from '@/lib/money';
import { AccountFormDialog } from './AccountFormDialog';
import { hasRegister } from '@/features/register/register-logic';
import { accountCurrencyLabel, showCurrencyPicker } from '@/features/currencies/fx-model';
import { AppName } from '@/components/brand/AppName';
import { useWriteLock } from '@/lib/write-lock';

/** Chart of accounts (spec 4.4): Number, Name (sub-accounts indented), Status, Account type, Detail type, Balance, Action. */
export function ChartOfAccountsPage() {
  const locked = useWriteLock();
  const accounts = useQuery(q.accounts());
  const detailTypes = useQuery(q.detailTypes());
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [status, setStatus] = useState<AccountStatusFilter>('active');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Account | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const navigate = useNavigate();
  const [actionError, setActionError] = useState<string | null>(null);

  // M8 P6: `/chart-of-accounts/$id` (a search result) opens that account's edit form once the list loads.
  const routeId = (useParams({ strict: false }) as { id?: string }).id;
  const [openedId, setOpenedId] = useState<string | null>(null);
  useEffect(() => {
    const hit = routeId && routeId !== openedId ? accounts.data?.find((a) => a.id === routeId) : undefined;
    if (!hit) return;
    setOpenedId(routeId!);
    setEditing(hit);
    setFormOpen(true);
  }, [routeId, openedId, accounts.data]);

  const all = useMemo(() => accounts.data ?? [], [accounts.data]);
  const rows = useMemo(() => {
    const keep = new Set(filterAccounts(accountTree(all), { status, search }).map((r) => r.id));
    return accountTree(
      all.filter((a) => keep.has(a.id)),
      all,
    );
  }, [all, status, search]);
  const detailLabel = useMemo(
    () => new Map((detailTypes.data ?? []).map((d) => [d.key, d.label])),
    [detailTypes.data],
  );
  const showDetail = Boolean(detailTypes.data);
  const showNumbers = all.some((a) => a.code);
  // M8-FX: a Currency column while multi-currency is on (A/R and A/P per currency show here too).
  const fx = useQuery(fxQ.settings());
  const showCurrency = showCurrencyPicker(fx.data);
  const home = fx.data?.baseCurrency ?? '';

  const openForm = useCallback((a: Account | null) => {
    setEditing(a);
    setFormOpen(true);
  }, []);

  const setActive = useCallback(
    async (a: Account, active: boolean) => {
      setActionError(null);
      try {
        await ds().setAccountActive(a.id, active);
        await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        toast(`${a.name} is now ${active ? 'active' : 'inactive'}.`);
      } catch (err) {
        setActionError(`Couldn’t change ${a.name}: ${errorMessage(err)}`);
      }
    },
    [queryClient, toast],
  );

  // Memoised: a new cell function remounts the cell, which would close an open row menu.
  const columns = useMemo<ColumnDef<AccountRow, unknown>[]>(
    () => [
      ...(showNumbers
        ? [
            {
              id: 'number',
              header: 'Number',
              accessorFn: (a: AccountRow) => a.code,
              sortingFn: 'alphanumeric' as const,
              meta: { filter: 'text' as const, width: '6rem' },
              cell: ({ row }: { row: { original: AccountRow } }) => (
                <span className="num">{row.original.code}</span>
              ),
            },
          ]
        : []),
      {
        id: 'name',
        header: 'Name',
        // The full name, so that a sub-account is found by its parent's name and sorts beside it.
        accessorFn: (a) => a.fullName,
        meta: { filter: 'text' },
        cell: ({ row, table }) => {
          const a = row.original;
          // Sorted or filtered, a row may be away from its parent: no indent, the full name instead.
          const { sorting, columnFilters } = table.getState();
          return sorting.length || columnFilters.length ? (
            a.fullName
          ) : (
            <span style={{ paddingLeft: `${a.depth * 20}px` }}>{a.name}</span>
          );
        },
      },
      {
        id: 'status',
        header: 'Status',
        accessorFn: (a) => (a.active ? 'Active' : 'Inactive'),
        meta: { filter: 'choice', width: '7rem' },
        cell: ({ row: { original: a } }) => (
          <Badge tone={a.active ? 'positive' : 'neutral'}>{a.active ? 'Active' : 'Inactive'}</Badge>
        ),
      },
      {
        id: 'type',
        header: 'Account type',
        accessorFn: (a) => accountTypeLabel(a.accountType),
        meta: { filter: 'choice' },
      },
      ...(showDetail
        ? [
            {
              id: 'detail',
              header: 'Detail type',
              accessorFn: (a: AccountRow) =>
                a.detailType ? (detailLabel.get(a.detailType) ?? a.detailType) : '',
              meta: { filter: 'choice' as const },
            },
          ]
        : []),
      ...(showCurrency
        ? [
            {
              id: 'currency',
              header: 'Currency',
              accessorFn: (a: AccountRow) => accountCurrencyLabel(a, home),
              meta: { filter: 'choice' as const },
            },
          ]
        : []),
      {
        id: 'balance',
        header: () => (
          <>
            <AppName /> balance
          </>
        ),
        accessorFn: (a) => (a.balanceSheet ? (a.balance ?? undefined) : undefined),
        sortUndefined: 'last',
        meta: { align: 'right', filter: 'money', filterLabel: 'Balance' },
        cell: ({ row: { original: a } }) => (
          <span className="num">
            {a.balanceSheet && a.balance !== null ? formatMoney(a.balance, { symbol: true }) : ''}
          </span>
        ),
      },
      {
        id: 'action',
        header: 'Action',
        meta: { align: 'right', width: '10rem' },
        cell: ({ row: { original: a } }) => (
          <div className="inline-flex items-center">
            {hasRegister(a) ? (
              // M8 P7: QBO's primary action for balance-sheet accounts.
              <Link
                to="/register/$accountId"
                params={{ accountId: a.id }}
                className="mr-3 whitespace-nowrap text-sm font-medium text-primary hover:underline"
                aria-label={`View register for ${a.name}`}
              >
                View register
              </Link>
            ) : null}
            <button
              hidden={locked}
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              onClick={() => openForm(a)}
              aria-label={`Edit ${a.name}`}
            >
              Edit
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger
                className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                aria-label={`More actions for ${a.name}`}
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {a.active ? (
                  <DropdownMenuItem onSelect={() => void setActive(a, false)}>Make inactive</DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => void setActive(a, true)}>Make active</DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [showNumbers, showDetail, showCurrency, detailLabel, home, openForm, setActive, locked],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Chart of accounts {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <Button variant="primary" aria-label="New account" onClick={() => openForm(null)}>
          New
        </Button>
      </div>

      {accounts.isError ? (
        <LoadError className="mt-6" error={accounts.error} onRetry={() => void accounts.refetch()} />
      ) : accounts.isPending ? (
        <Loading label="Loading accounts…" />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative w-full sm:w-auto">
              <span className="sr-only">Search accounts</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by name or number"
                className="h-8 w-full rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary sm:w-72"
              />
            </label>
            <label htmlFor="account-status" className="text-sm font-medium sm:ml-2">
              Status
            </label>
            <Select
              id="account-status"
              className="w-36"
              value={status}
              onChange={(e) => setStatus(e.target.value as AccountStatusFilter)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </Select>
          </div>
          <div className="mt-3 max-w-xl">
            <FormAlert>{actionError}</FormAlert>
          </div>
          <div className="mt-3">
            <DataTable
              ariaLabel="Chart of accounts"
              tableClassName="min-w-[980px]"
              data={rows}
              columns={columns}
              getRowId={(a) => a.id}
              rowProps={(a) => ({ className: a.active ? undefined : 'text-muted' })}
              pager={false}
              emptyMessage="No accounts match this view."
            />
          </div>
        </>
      )}
      <AccountFormDialog
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          // Closing drops the `/$id` of a search result, so the same result opens again.
          if (!o && routeId) void navigate({ to: '/chart-of-accounts', replace: true });
        }}
        account={editing}
      />
    </div>
  );
}
