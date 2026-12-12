import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef, ExpandedState, Row, RowSelectionState } from '@tanstack/react-table';
import {
  ChevronDown,
  Download,
  Filter,
  Link2,
  Printer,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge, Money } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { mockApi } from '@/mocks/api';
import type { FeedStatus, FeedTxn } from '@/mocks/fixtures/banking';
import { FeedRowEditor } from './FeedRowEditor';

/** Bank transactions (spec 5.1): account cards, For review / Categorized / Excluded, inline row editor. */
export function BankTransactionsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: accounts = [] } = useQuery(q.bankAccounts());
  const [accountId, setAccountId] = useState('ba1');
  const { data: feed = [] } = useQuery(q.feed(accountId));
  const [tab, setTab] = useState<FeedStatus>('review');
  const [quick, setQuick] = useState<'all' | 'recognized'>('all');
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [expanded, setExpanded] = useState<ExpandedState>({});

  const setStatus = useMutation({
    mutationFn: (v: { ids: string[]; status: FeedStatus; result?: string }) =>
      mockApi.setFeedStatus(v.ids, v.status, v.result),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['bank-feed'] });
      void qc.invalidateQueries({ queryKey: ['bank-accounts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      setSelection({});
      setExpanded({});
    },
  });
  const del = useMutation({
    mutationFn: (ids: string[]) => mockApi.deleteFeed(ids),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['bank-feed'] }),
  });

  const counts = {
    review: feed.filter((f) => f.status === 'review').length,
    categorized: feed.filter((f) => f.status === 'categorized').length,
    excluded: feed.filter((f) => f.status === 'excluded').length,
  };

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return feed.filter(
      (f) =>
        f.status === tab &&
        (quick === 'all' || f.suggestion.kind !== 'none') &&
        (!s ||
          f.description.toLowerCase().includes(s) ||
          f.payee?.toLowerCase().includes(s) ||
          formatMoney(Math.abs(f.amount)).includes(s)),
    );
  }, [feed, tab, quick, search]);

  const selectedIds = Object.keys(selection).filter((k) => selection[k]);

  const accept = (txn: FeedTxn, result: string) => {
    setStatus.mutate({ ids: [txn.id], status: 'categorized', result });
    toast(`${result} · ${formatMoney(Math.abs(txn.amount), { symbol: true })} (sample data)`);
  };

  const columns = useMemo<ColumnDef<FeedTxn, unknown>[]>(() => {
    const base: ColumnDef<FeedTxn, unknown>[] = [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (f) => f.date,
        meta: { width: '104px' },
        cell: (i) => <span className="num">{formatDate(String(i.getValue()))}</span>,
      },
      {
        id: 'description',
        header: 'Description',
        accessorFn: (f) => f.description,
        cell: ({ row: { original: f } }) => (
          <span className="font-mono text-[12.5px] text-muted">{f.description}</span>
        ),
      },
      {
        id: 'payee',
        header: 'Payee',
        accessorFn: (f) => f.payee ?? '',
        cell: (i) => String(i.getValue()) || <span className="text-subtle">—</span>,
      },
    ];
    const money: ColumnDef<FeedTxn, unknown>[] = [
      {
        id: 'spent',
        header: 'Spent',
        accessorFn: (f) => (f.amount < 0 ? -f.amount : 0),
        meta: { align: 'right', width: '120px' },
        cell: ({ row: { original: f } }) =>
          f.amount < 0 ? <Money>{formatMoney(-f.amount, { symbol: true })}</Money> : null,
      },
      {
        id: 'received',
        header: 'Received',
        accessorFn: (f) => (f.amount > 0 ? f.amount : 0),
        meta: { align: 'right', width: '120px' },
        cell: ({ row: { original: f } }) =>
          f.amount > 0 ? <Money>{formatMoney(f.amount, { symbol: true })}</Money> : null,
      },
    ];
    if (tab === 'review') {
      return [
        ...base,
        {
          id: 'category',
          header: 'Category or match',
          enableSorting: false,
          cell: ({ row: { original: f } }) => <SuggestionCell txn={f} />,
        },
        ...money,
        {
          id: 'action',
          header: 'Action',
          enableSorting: false,
          meta: { align: 'right', width: '100px' },
          cell: ({ row }) => <ReviewAction row={row} onAccept={accept} />,
        },
      ];
    }
    return [
      ...base,
      {
        id: 'result',
        header: tab === 'categorized' ? 'Added or matched' : 'Reason',
        accessorFn: (f) => f.result ?? '',
        cell: (i) =>
          tab === 'categorized' ? (
            <span className="text-primary">{String(i.getValue())}</span>
          ) : (
            <span className="text-muted">Excluded</span>
          ),
      },
      ...money,
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '120px' },
        cell: ({ row: { original: f } }) => (
          <span className="inline-flex gap-3">
            <button
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              onClick={() => setStatus.mutate({ ids: [f.id], status: 'review' })}
            >
              Undo
            </button>
            {tab === 'excluded' ? (
              <button
                type="button"
                className="text-sm font-medium text-danger hover:underline"
                onClick={() => del.mutate([f.id])}
              >
                Delete
              </button>
            ) : null}
          </span>
        ),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const account = accounts.find((a) => a.id === accountId);

  return (
    <div className="mx-auto max-w-[1320px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Bank transactions</h1>
        <div className="flex items-center gap-2">
          <Button variant="link" className="mr-2">
            Go to registers
          </Button>
          <Button>
            <Link2 /> Link account
          </Button>
          <div className="flex">
            <Button
              variant="primary"
              className="rounded-r-none"
              onClick={() => toast('Feeds are up to date (sample data).', 'info')}
            >
              <RefreshCw /> Update
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="primary"
                  className="rounded-l-none border-l border-white/25 px-2"
                  aria-label="More update options"
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem>Upload from file</DropdownMenuItem>
                <DropdownMenuItem>Manage connections</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {/* Account cards */}
      <div className="mt-4 flex gap-3 overflow-x-auto pb-1" role="tablist" aria-label="Bank accounts">
        {accounts.map((a) => {
          const active = a.id === accountId;
          return (
            <button
              key={a.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setAccountId(a.id);
                setSelection({});
                setExpanded({});
              }}
              className={cn(
                'w-[260px] shrink-0 rounded-lg border bg-surface p-3.5 text-left shadow-sm transition-colors',
                active ? 'border-primary ring-2 ring-primary/25' : 'border-border hover:border-border-strong',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">{a.name}</p>
                  <p className="text-xs text-subtle">•••• {a.mask}</p>
                </div>
                {a.toReview ? <Badge tone="primary">{a.toReview}</Badge> : null}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-y-0.5 text-xs">
                <dt className="text-muted">Bank balance</dt>
                <dd className="num text-right font-medium">{formatMoney(a.bankBalance, { symbol: true })}</dd>
                <dt className="text-muted">In Evenbooks</dt>
                <dd className="num text-right font-medium">
                  {formatMoney(a.booksBalance, { symbol: true })}
                </dd>
              </dl>
              <p className="mt-2 text-[11px] text-subtle">Updated {a.updated}</p>
            </button>
          );
        })}
      </div>

      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v as FeedStatus);
          setSelection({});
          setExpanded({});
        }}
        className="mt-5"
      >
        <TabsList aria-label={`Transactions for ${account?.name ?? 'account'}`}>
          <TabsTrigger value="review">For review ({counts.review})</TabsTrigger>
          <TabsTrigger value="categorized">Categorized ({counts.categorized})</TabsTrigger>
          <TabsTrigger value="excluded">Excluded ({counts.excluded})</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button disabled={selectedIds.length === 0}>
              Batch actions <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {tab === 'review' ? (
              <>
                <DropdownMenuItem
                  onSelect={() =>
                    setStatus.mutate({
                      ids: selectedIds,
                      status: 'categorized',
                      result: 'Accepted suggestion',
                    })
                  }
                >
                  Accept selected
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    setStatus.mutate({
                      ids: selectedIds,
                      status: 'categorized',
                      result: 'Expense · Uncategorized Expense',
                    })
                  }
                >
                  Categorize selected
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setStatus.mutate({ ids: selectedIds, status: 'excluded' })}>
                  Exclude selected
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuItem onSelect={() => setStatus.mutate({ ids: selectedIds, status: 'review' })}>
                Undo
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {tab === 'review' ? (
          <div
            className="flex rounded-md border border-border-strong p-0.5"
            role="group"
            aria-label="Quick filter"
          >
            {(['all', 'recognized'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={quick === k}
                onClick={() => setQuick(k)}
                className={cn(
                  'rounded-sm px-2.5 py-1 text-[13px]',
                  quick === k ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:text-fg',
                )}
              >
                {k === 'all' ? 'All' : 'Recognized'}
              </button>
            ))}
          </div>
        ) : null}
        <label className="relative">
          <span className="sr-only">Search by description, check number or amount</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by description, check no. or amount"
            className="h-8 w-80 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
          />
        </label>
        <Button>
          <Filter /> Filter
        </Button>
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="icon" aria-label="Print">
            <Printer />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Export">
            <Download />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Column settings">
            <Settings2 />
          </Button>
        </div>
      </div>

      <div className="mt-3">
        <DataTable
          ariaLabel={`${tab} transactions`}
          data={rows}
          columns={columns}
          getRowId={(f) => f.id}
          selectable
          rowSelection={selection}
          onRowSelectionChange={setSelection}
          expanded={expanded}
          onExpandedChange={setExpanded}
          renderExpanded={
            tab === 'review'
              ? (row) => (
                  <FeedRowEditor
                    txn={row.original}
                    onDone={accept}
                    onExclude={() => setStatus.mutate({ ids: [row.original.id], status: 'excluded' })}
                  />
                )
              : undefined
          }
          emptyMessage={tab === 'review' ? 'You’re all caught up. Nothing to review.' : 'Nothing here.'}
        />
      </div>
    </div>
  );
}

function SuggestionCell({ txn }: { txn: FeedTxn }) {
  const s = txn.suggestion;
  switch (s.kind) {
    case 'match':
      return (
        <span className="inline-flex items-center gap-1.5 text-positive">
          <Link2 className="size-3.5" />
          {s.candidates.length === 1 ? s.candidates[0]?.label : `${s.candidates.length} matches found`}
        </span>
      );
    case 'category':
      return (
        <span className="inline-flex items-center gap-1.5">
          {s.category}
          {s.rule ? (
            <Badge tone="info" title={`Rule: ${s.rule}`}>
              <Sparkles className="size-3" /> Rule
            </Badge>
          ) : null}
        </span>
      );
    case 'transfer':
      return <span>Transfer to {s.account}</span>;
    default:
      return <span className="text-subtle">Uncategorized</span>;
  }
}

function ReviewAction({
  row,
  onAccept,
}: {
  row: Row<FeedTxn>;
  onAccept: (t: FeedTxn, result: string) => void;
}) {
  const f = row.original;
  const label = f.suggestion.kind === 'match' ? 'Match' : f.suggestion.kind === 'none' ? 'View' : 'Add';
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className="text-sm font-semibold text-primary hover:underline"
        onClick={(e) => {
          e.stopPropagation();
          if (f.suggestion.kind === 'none') row.toggleExpanded();
          else if (f.suggestion.kind === 'match')
            onAccept(f, `Matched · ${f.suggestion.candidates[0]?.label ?? 'record'}`);
          else if (f.suggestion.kind === 'transfer') onAccept(f, `Transfer · ${f.suggestion.account}`);
          else onAccept(f, `${f.amount < 0 ? 'Expense' : 'Deposit'} · ${f.suggestion.category}`);
        }}
      >
        {label}
      </button>
      <button
        type="button"
        aria-label={row.getIsExpanded() ? 'Close details' : 'Open details'}
        aria-expanded={row.getIsExpanded()}
        onClick={(e) => {
          e.stopPropagation();
          row.toggleExpanded();
        }}
        className="rounded-sm p-0.5 text-muted hover:bg-surface-hover"
      >
        <ChevronDown className={cn('size-4 transition-transform', row.getIsExpanded() && 'rotate-180')} />
      </button>
    </span>
  );
}
