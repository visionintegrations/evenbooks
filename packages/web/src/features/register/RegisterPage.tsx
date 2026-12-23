import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, Search } from 'lucide-react';
import { DataTable } from '@/components/ui/data-table';
import { Input, Select } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { InternalLink } from '@/features/attachments/InternalLink';
import { accountTypeLabel } from '@/lib/accounts';
import { formatDate } from '@/lib/dates';
import { formatMoney, type Cents } from '@/lib/money';
import { registerQueries } from './register-data';
import { fxQ } from '@/data/fx-queries';
import { isForeign } from '@/features/currencies/doc-fx';
import {
  filterRegister,
  periodRange,
  REGISTER_PERIODS,
  registerColumns,
  registerHref,
  registerTypes,
  type RegisterPeriod,
  type RegisterRow,
} from './register-logic';

const money = (c: Cents | null) => (c === null ? '' : formatMoney(c));

/** The line's text, linked to its transaction when that has a screen. */
function cell(r: RegisterRow, content: string) {
  const href = registerHref(r.link);
  return href ? (
    <InternalLink href={href} className="text-primary hover:underline">
      {content || 'Open'}
    </InternalLink>
  ) : (
    content
  );
}

const WIDE_ONLY = 'max-md:hidden';

/**
 * Account register / account history (spec 4.4): one balance-sheet account's lines with the running balance,
 * filtered by dates (engine) and by type or text (here); each line opens its transaction. The running balance shows
 * only in date order over every line: not while a column is sorted or anything narrows the lines.
 */
export function RegisterPage() {
  const { accountId } = useParams({ strict: false }) as { accountId: string };
  const sample = useIsSampleData();
  const accounts = useQuery(q.accounts());
  const [period, setPeriod] = useState<RegisterPeriod>('all');
  const [custom, setCustom] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [newestFirst, setNewestFirst] = useState(false);
  const range = useMemo(() => periodRange(period, undefined, custom), [period, custom]);
  const register = useQuery(registerQueries.register(accountId, range));

  const account = accounts.data?.find((a) => a.id === accountId);
  // M8-FX slice 4: the engine's register lines are in home currency only (no foreign amounts per line yet).
  const fx = useQuery(fxQ.settings()).data;
  const foreignAccount = isForeign(fx, account?.currency) ? account!.currency!.toUpperCase() : null;
  const cols = useMemo(() => registerColumns(account?.accountType ?? ''), [account?.accountType]);
  const money1 = cols.first === 'decrease' ? 'decrease' : 'increase';
  const money2 = cols.first === 'decrease' ? 'increase' : 'decrease';
  const rows = useMemo(
    () => filterRegister(register.data?.rows ?? [], { type, search, newestFirst }),
    [register.data, type, search, newestFirst],
  );
  const types = useMemo(() => registerTypes(register.data?.rows ?? []), [register.data]);

  const narrowed = Boolean(type) || Boolean(search.trim());
  const [viewChanged, setViewChanged] = useState(false);
  const hideBalance = narrowed || viewChanged;
  // Away from date order over every line the beginning balance row means nothing either.
  const data = useMemo(() => (hideBalance ? rows.filter((r) => !r.opening) : rows), [rows, hideBalance]);

  const columns = useMemo<ColumnDef<RegisterRow, unknown>[]>(() => {
    const text = (
      id: 'refNo' | 'payee' | 'account' | 'memo',
      header: string,
    ): ColumnDef<RegisterRow, unknown> => ({
      id,
      header,
      accessorFn: (r) => r[id],
      meta: { filter: 'text', className: WIDE_ONLY },
    });
    const amount = (id: 'increase' | 'decrease', header: string): ColumnDef<RegisterRow, unknown> => ({
      id,
      header,
      accessorFn: (r) => r[id] ?? undefined,
      sortUndefined: 'last',
      meta: { align: 'right', filter: 'money' },
      cell: ({ row: { original: r } }) => <span className="num">{money(r[id])}</span>,
    });
    return [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (r) => r.date,
        meta: { filter: 'date', className: 'md:w-28' },
        cell: ({ row: { original: r } }) => (
          <>
            {r.date ? cell(r, formatDate(r.date)) : ''}
            <span className="block max-w-32 truncate text-xs text-muted md:hidden">
              {r.opening ? r.memo : [r.type, r.payee].filter(Boolean).join(', ')}
            </span>
          </>
        ),
      },
      text('refNo', 'Ref no.'),
      {
        id: 'type',
        header: 'Type',
        accessorFn: (r) => r.type,
        meta: {
          filter: 'choice',
          choices: types.map((t) => ({ value: t, label: t })),
          className: WIDE_ONLY,
        },
        cell: ({ row: { original: r } }) => (r.opening ? '' : cell(r, r.type)),
      },
      text('payee', 'Payee'),
      text('account', 'Account'),
      text('memo', 'Memo'),
      amount(money1, cols[money1]),
      amount(money2, cols[money2]),
      {
        id: 'balance',
        header: 'Balance',
        meta: { align: 'right' },
        cell: ({ row, table }) => {
          // Read from the table as well, so a sorted or filtered line never shows a balance, even for one render.
          const { sorting, columnFilters } = table.getState();
          return narrowed || sorting.length || columnFilters.length ? null : (
            <span className="num">{money(row.original.balance)}</span>
          );
        },
      },
    ];
  }, [cols, money1, money2, narrowed, types]);

  return (
    <div className="mx-auto max-w-[1400px] px-6 py-5">
      <Link
        to="/chart-of-accounts"
        className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
      >
        <ChevronLeft className="size-4" /> Chart of accounts
      </Link>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{account ? account.name : 'Register'}</h1>
          <p className="text-sm text-muted">
            {account ? `${accountTypeLabel(account.accountType)} · ` : ''}Account history
          </p>
          {foreignAccount ? (
            <p className="mt-1 text-sm text-muted" data-testid="register-currency-note">
              A {foreignAccount} account. Amounts and balances here are in {fx?.baseCurrency}, the home
              currency, as the ledger records them.
            </p>
          ) : null}
        </div>
        {register.data ? (
          <div className="text-right">
            <p className="text-xs uppercase tracking-wide text-muted">Ending balance</p>
            <p className="num text-2xl font-semibold" data-testid="register-ending-balance">
              {formatMoney(register.data.ending, { symbol: true })}
            </p>
          </div>
        ) : null}
      </div>

      {sample ? (
        <p className="mt-6 rounded-md border border-border bg-surface px-4 py-6 text-sm text-muted">
          Sample data has no ledger lines, so there is no register to show. Sign in to a company to see
          account history.
        </p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Select
              aria-label="Dates"
              className="w-40"
              value={period}
              onChange={(e) => setPeriod(e.target.value as RegisterPeriod)}
            >
              {REGISTER_PERIODS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
            {period === 'custom' ? (
              <>
                <Input
                  type="date"
                  aria-label="From"
                  className="w-40"
                  value={custom.from}
                  onChange={(e) => setCustom({ ...custom, from: e.target.value })}
                />
                <Input
                  type="date"
                  aria-label="To"
                  className="w-40"
                  value={custom.to}
                  onChange={(e) => setCustom({ ...custom, to: e.target.value })}
                />
              </>
            ) : null}
            <Select
              aria-label="Transaction type"
              className="w-44"
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              <option value="">All types</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
            <label className="relative">
              <span className="sr-only">Search register</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Payee, memo or ref no."
                className="h-8 w-64 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <label className="ml-2 inline-flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={newestFirst}
                onChange={(e) => setNewestFirst(e.target.checked)}
              />
              Newest first
            </label>
          </div>

          {register.isError ? (
            <LoadError className="mt-6" error={register.error} onRetry={() => void register.refetch()} />
          ) : !register.data ? (
            <Loading label="Loading register…" />
          ) : (
            <>
              {register.data.notice ? (
                <p className="mt-3 text-sm text-muted" role="note">
                  {register.data.notice} Sorting and filters cover only the lines shown here.
                </p>
              ) : null}
              {hideBalance ? (
                <p className="mt-3 text-sm text-muted" role="status">
                  The running balance is hidden: it only adds up in date order over every line. Clear the
                  column sort, filters and search to see it.
                </p>
              ) : null}
              <div className="mt-3">
                <DataTable
                  ariaLabel="Register"
                  tableClassName="max-md:text-xs max-md:[&_td]:px-1.5 max-md:[&_th]:px-1.5 md:min-w-[1100px]"
                  data={data}
                  columns={columns}
                  getRowId={(r) => r.id}
                  rowProps={(r) => ({
                    className: r.opening ? 'text-muted' : undefined,
                    'data-testid': 'register-row',
                  })}
                  pager={false}
                  onViewChange={setViewChanged}
                  emptyMessage={
                    narrowed ? 'No transactions match this view.' : 'No transactions in this period.'
                  }
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
