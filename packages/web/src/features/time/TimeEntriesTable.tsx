/** Time entries table (Time hub list and the project's Time activity tab). */
import { useMemo } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/ui/data-table';
import { Badge, Money } from '@/components/ui/misc';
import type { TimeActivity } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatDuration, TIME_STATUS_LABEL } from './time-logic';
import type { TimeLookups } from './use-time-lookups';

/**
 * Shown when a time list is partial (the engine has more entries than the web reads): sums over the rows on
 * screen would understate, so the screen says so instead of presenting them as complete.
 */
export function PartialListNotice({ shown, total }: { shown: number; total: number }) {
  if (shown >= total) return null;
  return (
    <p
      role="status"
      aria-label="Partial list"
      className="mb-3 rounded-md border border-border bg-surface px-4 py-2 text-sm"
    >
      Showing {shown.toLocaleString('en-US')} of {total.toLocaleString('en-US')} entries. Narrow the dates to
      see every entry and complete totals.
    </p>
  );
}

export function TimeEntriesTable({
  entries,
  lookups,
  emptyMessage,
  showLaborCost = false,
  columnFilters,
  onFilteredIds,
}: {
  entries: TimeActivity[];
  lookups: TimeLookups;
  emptyMessage: string;
  showLaborCost?: boolean;
  /** Off when `entries` is only part of the range. */
  columnFilters?: boolean;
  onFilteredIds?: (ids: string[] | null) => void;
}) {
  const navigate = useNavigate();
  const columns = useMemo<ColumnDef<TimeActivity, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (t) => t.date,
        meta: { width: '110px' },
        cell: ({ row: { original: t } }) => <span className="num">{formatDate(t.date)}</span>,
      },
      { id: 'name', header: 'Name', accessorFn: (t) => lookups.workerName(t.workerType, t.workerId) },
      {
        id: 'customer',
        header: 'Customer/Project',
        accessorFn: (t) => lookups.customerProjectName(t.customerId, t.projectId),
      },
      { id: 'service', header: 'Service', accessorFn: (t) => lookups.itemName(t.itemId) },
      { id: 'description', header: 'Description', accessorFn: (t) => t.description },
      {
        id: 'duration',
        header: 'Duration',
        accessorFn: (t) => t.minutes,
        meta: {
          filter: 'number',
          filterLabel: 'Duration in hours',
          filterValue: (t) => t.minutes / 60,
          align: 'right',
          width: '90px',
        },
        cell: ({ row: { original: t } }) => <span className="num">{formatDuration(t.minutes)}</span>,
      },
      {
        id: 'amount',
        header: 'Billable amount',
        accessorFn: (t) => t.billableAmount,
        meta: { filterValue: (t) => (t.billable ? t.billableAmount : null), align: 'right', width: '130px' },
        cell: ({ row: { original: t } }) =>
          t.billable ? (
            <Money>{formatMoney(t.billableAmount)}</Money>
          ) : (
            <span className="text-subtle">–</span>
          ),
      },
      ...(showLaborCost
        ? [
            {
              id: 'labor',
              header: 'Labor cost',
              accessorFn: (t: TimeActivity) => t.laborCost ?? 0,
              meta: {
                filterValue: (t: TimeActivity) => t.laborCost ?? null,
                align: 'right' as const,
                width: '110px',
              },
              cell: ({ row: { original: t } }: { row: { original: TimeActivity } }) => (
                <Money>{formatMoney(t.laborCost ?? 0)}</Money>
              ),
            },
          ]
        : []),
      {
        id: 'status',
        header: 'Status',
        accessorFn: (t) => TIME_STATUS_LABEL[t.status],
        meta: { filter: 'choice', width: '150px' },
        cell: ({ row: { original: t } }) => (
          <span className="inline-flex items-center gap-1">
            <Badge
              tone={t.status === 'billed' ? 'positive' : t.status === 'unbilled' ? 'warning' : 'neutral'}
            >
              {TIME_STATUS_LABEL[t.status]}
            </Badge>
            {t.invoiceId ? (
              <Link
                to="/invoices/$id"
                params={{ id: t.invoiceId }}
                className="text-xs text-primary hover:underline"
                onClick={(e) => e.stopPropagation()}
              >
                Open invoice
              </Link>
            ) : null}
          </span>
        ),
      },
    ],
    [lookups, showLaborCost],
  );
  return (
    <DataTable
      ariaLabel="Time entries"
      data={entries}
      columns={columns}
      getRowId={(t) => t.id}
      onRowClick={(t) => void navigate({ to: '/time/$id', params: { id: t.id } })}
      emptyMessage={emptyMessage}
      columnFilters={columnFilters}
      onFilteredIds={onFilteredIds}
    />
  );
}
