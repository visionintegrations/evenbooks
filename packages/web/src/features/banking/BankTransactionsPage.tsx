import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ColumnDef, ExpandedState, Row, RowSelectionState } from '@tanstack/react-table';
import { ChevronDown, Link2, RefreshCw, Search, Sparkles, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge, Money } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { bq, invalidateBanking } from '@/data/banking/queries';
import { bankingDs } from '@/data/banking/source';
import type { FeedLine, FeedResult, FeedStatus } from '@/data/banking/types';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { FeedRowEditor, type FeedAction } from './FeedRowEditor';
import { UploadWizard } from './UploadWizard';
import { matchLabel } from '@/data/banking/labels';
import { AppName } from '@/components/brand/AppName';
import { useWriteLock } from '@/lib/write-lock';

/** Bank transactions (spec 5.1): account cards, For review / Categorized / Excluded, inline row editor. */
export function BankTransactionsPage() {
  const locked = useWriteLock();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: accounts = [] } = useQuery(bq.accounts());
  const [picked, setPicked] = useState<string | null>(null);
  const accountId = picked ?? accounts[0]?.id ?? '';
  const [tab, setTab] = useState<FeedStatus>('review');
  const review = useQuery(bq.transactions(accountId, 'review'));
  const categorized = useQuery(bq.transactions(accountId, 'categorized'));
  const excluded = useQuery(bq.transactions(accountId, 'excluded'));
  const current = { review, categorized, excluded }[tab].data;
  const feed = useMemo(() => current ?? [], [current]);
  const [quick, setQuick] = useState<'all' | 'recognized'>('all');
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [uploadOpen, setUploadOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);

  const done = () => {
    invalidateBanking(qc);
    setSelection({});
    setExpanded({});
  };
  const fail = (e: unknown) => toast(errorMessage(e), 'info');

  const act = useMutation({
    mutationFn: async ({ txn, action }: { txn: FeedLine; action: FeedAction }) => {
      const ds = bankingDs();
      if (action.kind === 'add') await ds.add(txn.id, action.input);
      else if (action.kind === 'match') await ds.match(txn.id, action.matches);
      else await ds.transfer(txn.id, action.accountId, action.memo);
      return { txn, action };
    },
    onSuccess: ({ txn, action }) => {
      done();
      toast(`${action.label} · ${formatMoney(Math.abs(txn.amount), { symbol: true })}`);
    },
    onError: fail,
  });
  const accept = useMutation({
    mutationFn: (ids: string[]) => bankingDs().accept(ids),
    onSuccess: (r) => {
      done();
      toast(
        r.failed
          ? `Accepted ${r.accepted}. ${r.failed} need a category first.`
          : `Accepted ${r.accepted} transaction${r.accepted === 1 ? '' : 's'}.`,
        r.failed ? 'info' : 'success',
      );
    },
    onError: fail,
  });
  const exclude = useMutation({
    mutationFn: (ids: string[]) => bankingDs().exclude(ids),
    onSuccess: (_r, ids) => {
      done();
      toast(`Excluded ${ids.length} transaction${ids.length === 1 ? '' : 's'}.`);
    },
    onError: fail,
  });
  const undo = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await bankingDs().undo(id);
    },
    onSuccess: (_r, ids) => {
      done();
      toast(`Moved ${ids.length} transaction${ids.length === 1 ? '' : 's'} back to For review.`);
    },
    onError: fail,
  });
  const busy = act.isPending || accept.isPending || exclude.isPending || undo.isPending;

  const counts = {
    review: review.data?.length ?? 0,
    categorized: categorized.data?.length ?? 0,
    excluded: excluded.data?.length ?? 0,
  };

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return feed.filter(
      (f) =>
        (tab !== 'review' || quick === 'all' || f.suggestion !== null) &&
        (!s ||
          f.description.toLowerCase().includes(s) ||
          f.payee?.toLowerCase().includes(s) ||
          f.referenceNo?.toLowerCase().includes(s) ||
          formatMoney(Math.abs(f.amount)).includes(s)),
    );
  }, [feed, tab, quick, search]);

  const selectedIds = Object.keys(selection).filter((k) => selection[k]);

  const columns = useMemo<ColumnDef<FeedLine, unknown>[]>(() => {
    const base: ColumnDef<FeedLine, unknown>[] = [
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
    const money: ColumnDef<FeedLine, unknown>[] = [
      {
        id: 'spent',
        header: 'Spent',
        accessorFn: (f) => (f.amount < 0 ? -f.amount : 0),
        meta: { filterValue: (f) => (f.amount < 0 ? -f.amount : null), align: 'right', width: '120px' },
        cell: ({ row: { original: f } }) =>
          f.amount < 0 ? <Money>{formatMoney(-f.amount, { symbol: true })}</Money> : null,
      },
      {
        id: 'received',
        header: 'Received',
        accessorFn: (f) => (f.amount > 0 ? f.amount : 0),
        meta: { filterValue: (f) => (f.amount > 0 ? f.amount : null), align: 'right', width: '120px' },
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
          accessorFn: (f) => suggestionText(f),
          cell: ({ row: { original: f } }) => <SuggestionCell txn={f} />,
        },
        ...money,
        {
          id: 'action',
          header: 'Action',
          enableSorting: false,
          meta: { align: 'right', width: '100px' },
          cell: ({ row }) => <ReviewAction row={row} onAccept={(id) => accept.mutate([id])} />,
        },
      ];
    }
    return [
      ...base,
      {
        id: 'result',
        header: tab === 'categorized' ? 'Added or matched' : 'Reason',
        accessorFn: (f) => resultLabel(f),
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
        meta: { align: 'right', width: '100px' },
        cell: ({ row: { original: f } }) => (
          <button
            hidden={locked}
            type="button"
            className="text-sm font-medium text-primary hover:underline"
            onClick={() => undo.mutate([f.id])}
          >
            Undo
          </button>
        ),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, locked]);

  const account = accounts.find((a) => a.id === accountId);

  return (
    <div className="mx-auto max-w-[1320px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Bank transactions</h1>
        <div className="flex items-center gap-2">
          {accountId ? (
            // M8 P7: the selected account's register.
            <Button variant="link" asChild>
              <Link to="/register/$accountId" params={{ accountId }}>
                Go to register
              </Link>
            </Button>
          ) : null}
          <Button variant="link" asChild className="mr-2">
            <Link to="/reconcile" search={accountId ? { accountId } : {}}>
              Reconcile
            </Link>
          </Button>
          <Button onClick={() => setLinkOpen(true)}>
            <Link2 /> Link account
          </Button>
          <div className="flex">
            <Button
              readOnlyOk
              variant="primary"
              className="rounded-r-none"
              onClick={() => {
                invalidateBanking(qc);
                toast('Bank transactions refreshed.', 'info');
              }}
            >
              <RefreshCw /> Update
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  readOnlyOk
                  variant="primary"
                  className="rounded-l-none border-l border-white/25 px-2"
                  aria-label="More update options"
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setUploadOpen(true)}>Upload from file</DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/rules">Manage rules</Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {accounts.length === 0 ? (
        <p className="mt-6 text-sm text-muted">
          Add a bank or credit card account in the chart of accounts, then upload a bank file here.
        </p>
      ) : null}

      {/* Account cards */}
      <div
        className="mt-4 flex gap-3 relative overflow-x-auto pb-1"
        role="tablist"
        aria-label="Bank accounts"
      >
        {accounts.map((a) => {
          const active = a.id === accountId;
          return (
            <button
              key={a.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setPicked(a.id);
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
                  <p className="text-xs text-subtle">
                    {a.accountType === 'credit-card' ? 'Credit card' : 'Bank account'}
                  </p>
                </div>
                {a.toReview ? <Badge tone="primary">{a.toReview}</Badge> : null}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-y-0.5 text-xs">
                <dt className="text-muted">Bank balance</dt>
                <dd className="num text-right font-medium">
                  {a.bankBalance === null ? '—' : formatMoney(a.bankBalance, { symbol: true })}
                </dd>
                <dt className="text-muted">
                  In <AppName />
                </dt>
                <dd className="num text-right font-medium">
                  {formatMoney(a.booksBalance, { symbol: true })}
                </dd>
              </dl>
              <p className="mt-2 text-[11px] text-subtle">
                {a.lastImportAt ? `Updated ${formatDate(a.lastImportAt.slice(0, 10))}` : 'No bank file yet'}
              </p>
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
            <Button disabled={selectedIds.length === 0 || busy}>
              Batch actions <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {tab === 'review' ? (
              <>
                <DropdownMenuItem onSelect={() => accept.mutate(selectedIds)}>
                  Accept selected
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => exclude.mutate(selectedIds)}>
                  Exclude selected
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuItem onSelect={() => undo.mutate(selectedIds)}>Undo</DropdownMenuItem>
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
        <Button className="ml-auto" onClick={() => setUploadOpen(true)} disabled={!accounts.length}>
          <Upload /> Upload from file
        </Button>
      </div>

      <div className="mt-3">
        <DataTable
          // Sort and filters belong to one account's tab. The first account is '' so that the table is not
          // thrown away when the accounts arrive.
          key={`${accountId === accounts[0]?.id ? '' : accountId}:${tab}`}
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
                    accountId={accountId}
                    busy={busy}
                    onDone={(action) => act.mutate({ txn: row.original, action })}
                    onExclude={() => exclude.mutate([row.original.id])}
                  />
                )
              : undefined
          }
          emptyMessage={tab === 'review' ? 'Nothing left to review.' : 'Nothing here.'}
        />
      </div>

      {uploadOpen ? (
        <UploadWizard
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          accounts={accounts}
          defaultAccountId={accountId}
        />
      ) : null}
      <LinkAccountDialog open={linkOpen} onOpenChange={setLinkOpen} onUpload={() => setUploadOpen(true)} />
    </div>
  );
}

function LinkAccountDialog({
  open,
  onOpenChange,
  onUpload,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onUpload: () => void;
}) {
  const { data: providers = [] } = useQuery({ ...bq.providers(), enabled: open });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Connect your bank">
        <ul className="grid grid-cols-1 gap-2">
          {providers.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <div>
                <p className="font-medium">{p.label}</p>
                {p.note ? <p className="text-xs text-muted">{p.note}</p> : null}
              </div>
              {p.kind === 'file' ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    onOpenChange(false);
                    onUpload();
                  }}
                >
                  Upload
                </Button>
              ) : (
                <Button disabled={!p.enabled}>{p.enabled ? 'Connect' : 'Not set up'}</Button>
              )}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function resultLabel(f: FeedLine): string {
  const r: FeedResult | null = f.result;
  if (!r) return '';
  if (r.type === 'match') return matchLabel(r.matches);
  if (r.type === 'engine') return r.referenceType ?? 'Recorded';
  const kind = {
    expense: 'Expense',
    deposit: 'Deposit',
    transfer: 'Transfer',
    service_charge: 'Service charge',
    interest_earned: 'Interest earned',
  }[r.kind];
  const names = r.lines.map((l) => l.accountName).filter(Boolean);
  if (r.lines.length > 1) return `${kind} · Split (${r.lines.length})`;
  return names.length ? `${kind} · ${names[0]}` : kind;
}

/** What the "Category or match" cell reads, for sorting and filtering. */
function suggestionText({ suggestion: s }: FeedLine): string {
  if (!s) return 'Uncategorized';
  if (s.action === 'exclude') return 'Exclude';
  if (s.action === 'transfer') return `Transfer · ${s.accountName ?? 'account'}`;
  return s.split ? 'Split' : (s.accountName ?? 'Uncategorized');
}

function SuggestionCell({ txn }: { txn: FeedLine }) {
  const s = txn.suggestion;
  if (!s) return <span className="text-subtle">Uncategorized</span>;
  const rule = s.ruleName ? (
    <Badge tone="info" title={`Rule: ${s.ruleName}`}>
      <Sparkles className="size-3" /> Rule
    </Badge>
  ) : null;
  if (s.action === 'exclude')
    return <span className="inline-flex items-center gap-1.5 text-muted">Exclude {rule}</span>;
  if (s.action === 'transfer')
    return (
      <span className="inline-flex items-center gap-1.5">
        Transfer · {s.accountName ?? 'account'} {rule}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      {s.split ? 'Split' : (s.accountName ?? 'Uncategorized')} {rule}
    </span>
  );
}

function ReviewAction({ row, onAccept }: { row: Row<FeedLine>; onAccept: (id: string) => void }) {
  const f = row.original;
  const s = f.suggestion;
  const ready = !!s && (s.action !== 'add' || s.split || !!s.accountName);
  const label = !s ? 'View' : s.action === 'exclude' ? 'Exclude' : 'Add';
  // A view-only role keeps View and the chevron, which only open the details.
  const locked = useWriteLock();
  return (
    <span className="inline-flex items-center gap-1">
      <button
        hidden={locked && !!s}
        type="button"
        className="text-sm font-semibold text-primary hover:underline"
        onClick={(e) => {
          e.stopPropagation();
          if (ready) onAccept(f.id);
          else row.toggleExpanded();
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
