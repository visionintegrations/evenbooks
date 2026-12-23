import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { MAX_LIST_PAGES } from '@/data/engine/paging';
import { q } from '@/data/queries';
import { LIST_LIMIT, type JournalSummary } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';

const columns: ColumnDef<JournalSummary, unknown>[] = [
  {
    id: 'date',
    header: 'Date',
    accessorFn: (j) => j.date,
    meta: { filter: 'date' },
    cell: ({ row: { original: j } }) => <span className="num">{formatDate(j.date)}</span>,
  },
  { id: 'no', header: 'Journal no.', accessorFn: (j) => j.journalNo, meta: { filter: 'text' } },
  { id: 'memo', header: 'Memo/Description', accessorFn: (j) => j.memo, meta: { filter: 'text' } },
  {
    id: 'amount',
    header: 'Amount',
    accessorFn: (j) => j.total,
    meta: { align: 'right', width: '140px', filter: 'money' },
    cell: ({ row: { original: j } }) => <Money>{formatMoney(j.total, { symbol: true })}</Money>,
  },
  {
    id: 'status',
    header: 'Status',
    accessorFn: (j) => (j.published ? 'Posted' : 'Draft'),
    meta: { filter: 'choice' },
    cell: ({ row: { original: j } }) =>
      j.published ? <Badge tone="positive">Posted</Badge> : <Badge>Draft</Badge>,
  },
];

/** Every journal entry (`/journal-entries`): a row opens the entry. */
export function JournalEntriesPage() {
  const journals = useQuery(q.journals());
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const canCreate = useCan()('ManualJournal', 'Create');
  const rows = useMemo(() => journals.data ?? [], [journals.data]);
  const newEntry = () => void navigate({ to: '/journal-entries/new' });

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Journal entries {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {canCreate ? (
          <Button variant="primary" onClick={newEntry}>
            New journal entry
          </Button>
        ) : null}
      </div>
      {journals.isError ? (
        <LoadError className="mt-6" error={journals.error} onRetry={() => void journals.refetch()} />
      ) : journals.isPending ? (
        <Loading label="Loading journal entries…" />
      ) : (
        <div className="mt-4">
          {rows.length === 0 ? (
            <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
              <p className="font-medium">No journal entries yet</p>
              <p className="mt-1 text-sm text-muted">
                Use a journal entry to move amounts directly between accounts.
              </p>
            </div>
          ) : (
            <DataTable
              ariaLabel="Journal entries"
              caps={[{ loaded: rows.length, cap: MAX_LIST_PAGES * LIST_LIMIT, noun: 'journal entries' }]}
              data={rows}
              columns={columns}
              getRowId={(j) => j.id}
              onRowClick={(j) => void navigate({ to: '/journal-entries/$id', params: { id: j.id } })}
              emptyMessage="No journal entries match these filters."
            />
          )}
        </div>
      )}
    </div>
  );
}
