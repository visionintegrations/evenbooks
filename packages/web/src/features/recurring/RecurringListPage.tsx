import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { RecurringResult, RecurringScheduleType, RecurringTemplate } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { RecurringScheduleDialog } from './RecurringScheduleDialog';
import {
  blankSchedule,
  lastErrorText,
  SCHEDULE_TYPES,
  scheduleFromTemplate,
  scheduleTypeLabel,
} from './recurring-schedule';

/** Query keys a generated transaction can change. */
const TXN_KEYS = [
  ['recurring'],
  ['bills'],
  ['expenses'],
  ['journals'],
  ['invoices'],
  ['customers'],
  ['accounts'],
  ['dashboard'],
  ['list-totals'],
];

/**
 * Recurring transactions (spec 9.3): every template, with Use and an Edit menu
 * (Edit, Pause/Resume, Run now, Delete) in the Action column.
 */
export function RecurringListPage() {
  const list = useQuery(q.recurring());
  const reminders = useQuery(q.recurringReminders());
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<RecurringScheduleType | ''>('');
  const [editing, setEditing] = useState<RecurringTemplate | null>(null);
  const [deleting, setDeleting] = useState<RecurringTemplate | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = () => Promise.all(TXN_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const created = (t: RecurringTemplate, r: RecurringResult) =>
    `${t.txnTypeLabel} dated ${formatDate(r.date)} created from “${t.name}”.${
      sample ? ' Sample data: nothing was sent to the server.' : ''
    }`;

  const action = useMutation({
    mutationFn: async ({ t, kind }: { t: RecurringTemplate; kind: 'use' | 'run' | 'pause' | 'resume' }) => {
      if (kind === 'use') return created(t, await ds().useRecurring(t.id));
      if (kind === 'run') return created(t, await ds().runRecurring(t.id));
      await ds().setRecurringPaused(t.id, kind === 'pause');
      return `“${t.name}” ${kind === 'pause' ? 'paused' : 'resumed'}.`;
    },
    onMutate: () => setActionError(null),
    onSuccess: async (message) => {
      await refresh();
      toast(message);
    },
    onError: async (err) => {
      setActionError(errorMessage(err));
      await refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (t: RecurringTemplate) => ds().deleteRecurring(t.id),
    onSuccess: async (_, t) => {
      setDeleting(null);
      await refresh();
      toast(`Template “${t.name}” deleted. Transactions it created are kept.`);
    },
    onError: (err) => {
      setDeleting(null);
      setActionError(errorMessage(err));
    },
  });

  const all = useMemo(() => list.data ?? [], [list.data]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter(
      (t) =>
        (!typeFilter || t.scheduleType === typeFilter) &&
        (!s ||
          t.name.toLowerCase().includes(s) ||
          t.contactName.toLowerCase().includes(s) ||
          t.txnTypeLabel.toLowerCase().includes(s)),
    );
  }, [all, search, typeFilter]);

  const busy = action.isPending || remove.isPending;
  const columns = useMemo<ColumnDef<RecurringTemplate, unknown>[]>(
    () => [
      {
        id: 'name',
        header: 'Template name',
        accessorFn: (t) => t.name,
        cell: ({ row: { original: t } }) => (
          <span>
            {t.name}
            {t.status === 'paused' ? (
              <Badge tone="warning" className="ml-2">
                Paused
              </Badge>
            ) : t.status === 'completed' ? (
              <Badge className="ml-2">Ended</Badge>
            ) : null}
            {t.lastError ? (
              <span className="block max-w-md text-xs text-danger" title={t.lastError}>
                {t.status === 'paused' ? 'Paused: ' : 'Last run failed: '}
                {lastErrorText(t.lastError)}
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: 'type',
        meta: { filter: 'choice' },
        header: 'Type',
        accessorFn: (t) => scheduleTypeLabel(t.scheduleType),
      },
      { id: 'txnType', meta: { filter: 'choice' }, header: 'Txn type', accessorFn: (t) => t.txnTypeLabel },
      { id: 'interval', meta: { filter: 'choice' }, header: 'Interval', accessorFn: (t) => t.intervalLabel },
      {
        id: 'previous',
        header: 'Previous date',
        accessorFn: (t) => t.previousDate ?? '',
        cell: ({ row: { original: t } }) => (
          <span className="num">{t.previousDate ? formatDate(t.previousDate) : ''}</span>
        ),
      },
      {
        id: 'next',
        meta: { filterValue: (t) => (t.status === 'active' ? t.nextDate : null) },
        header: 'Next date',
        accessorFn: (t) => t.nextDate ?? '',
        cell: ({ row: { original: t } }) => (
          <span className="num">{t.nextDate && t.status === 'active' ? formatDate(t.nextDate) : ''}</span>
        ),
      },
      { id: 'contact', header: 'Customer/Vendor', accessorFn: (t) => t.contactName },
      {
        id: 'amount',
        header: 'Amount before tax',
        accessorFn: (t) => t.amount,
        meta: { align: 'right', width: '150px' },
        cell: ({ row: { original: t } }) => <Money>{formatMoney(t.amount, { symbol: true })}</Money>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '150px' },
        cell: ({ row: { original: t } }) => (
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <Button
              variant="link"
              size="sm"
              disabled={busy}
              aria-label={`Use ${t.name}`}
              onClick={() => action.mutate({ t, kind: 'use' })}
            >
              Use
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={`Edit menu for ${t.name}`} disabled={busy}>
                  Edit <ChevronDown className="ml-0.5 size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setEditing(t)}>Edit schedule</DropdownMenuItem>
                {t.status === 'active' ? (
                  <DropdownMenuItem onSelect={() => action.mutate({ t, kind: 'pause' })}>
                    Pause
                  </DropdownMenuItem>
                ) : null}
                {t.status === 'paused' ? (
                  <DropdownMenuItem onSelect={() => action.mutate({ t, kind: 'resume' })}>
                    Resume
                  </DropdownMenuItem>
                ) : null}
                {t.scheduleType !== 'unscheduled' && t.status === 'active' ? (
                  <DropdownMenuItem onSelect={() => action.mutate({ t, kind: 'run' })}>
                    Run now
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setDeleting(t)}>Delete</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [action, busy],
  );

  const due = reminders.data ?? [];

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">
        Recurring transactions {sample ? <Badge tone="warning">Sample data</Badge> : null}
      </h1>
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading recurring transactions…" />
      ) : (
        <>
          {due.length > 0 ? (
            <section
              aria-label="Reminders"
              className="mt-4 rounded-md border border-warning/40 bg-warning/5 px-4 py-3 text-sm"
            >
              <p className="font-medium">
                {due.length === 1 ? '1 reminder is due' : `${due.length} reminders are due`}
              </p>
              <ul className="mt-1 space-y-1">
                {due.map((t) => (
                  <li key={t.id} className="flex items-center gap-3">
                    <span>
                      {t.name} ({t.txnTypeLabel}, {t.nextDate ? formatDate(t.nextDate) : ''})
                    </span>
                    <Button
                      variant="link"
                      size="sm"
                      disabled={busy}
                      onClick={() => action.mutate({ t, kind: 'run' })}
                    >
                      Create now
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <div className="mt-4 flex items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search templates</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, type or contact"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <Select
              aria-label="Template type"
              className="w-40"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as RecurringScheduleType | '')}
            >
              <option value="">All types</option>
              {SCHEDULE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </div>
          {actionError ? (
            <p role="alert" className="mt-3 rounded-sm border border-danger/40 bg-danger/5 px-3 py-2 text-sm">
              {actionError}
            </p>
          ) : null}
          <div className="mt-3">
            {all.length === 0 ? (
              <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
                <p className="font-medium">No recurring templates yet</p>
                <p className="mt-1 text-sm text-muted">
                  Open a bill, expense or invoice and select Make recurring to repeat it on a schedule.
                </p>
              </div>
            ) : (
              <DataTable
                ariaLabel="Recurring transactions"
                data={rows}
                columns={columns}
                getRowId={(t) => t.id}
                onRowClick={(t) => setEditing(t)}
                emptyMessage="No templates match this view."
              />
            )}
          </div>
        </>
      )}

      <RecurringScheduleDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title="Edit recurring template"
        txnLabel={editing?.txnTypeLabel ?? 'Transaction'}
        initial={editing ? scheduleFromTemplate(editing) : blankSchedule()}
        onSave={async (schedule) => {
          if (!editing) return;
          await ds().updateRecurringSchedule(editing.id, schedule);
          await refresh();
          toast(`Template “${schedule.name}” saved.`);
        }}
      />

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent title="Delete template?" className="w-[min(440px,92vw)]">
          <p className="text-sm">
            Delete “{deleting?.name}”? Transactions it already created stay in your books.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting)}
            >
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
