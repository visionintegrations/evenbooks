import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/ui/data-table';
import { Badge, Money } from '@/components/ui/misc';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { rowIssues } from './import-logic';
import { IssuesCell } from './IssuesCell';
import type { ImportStep, PreviewColumn, QboPlanAction, QboPlanRow } from './types';

export type PreviewFilter = 'all' | 'errors' | 'warnings';

const ACTION: Record<QboPlanAction, { label: string; tone: 'positive' | 'info' | 'neutral' }> = {
  create: { label: 'New', tone: 'positive' },
  update: { label: 'Update', tone: 'info' },
  match: { label: 'Link existing', tone: 'neutral' },
};

/** A display value from the row's engine data (no arithmetic; cents are only formatted). */
const rawValue = (data: QboPlanRow['data'], col: PreviewColumn) =>
  col.keys.map((k) => data?.[k]).find((v) => v !== undefined && v !== null && v !== '');

function cellValue(data: QboPlanRow['data'], col: PreviewColumn) {
  const raw = rawValue(data, col);
  if (raw === undefined) return '';
  if (col.money && typeof raw === 'number') return <Money>{formatMoney(raw)}</Money>;
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return formatDate(raw);
  return String(raw);
}

const dataColumn = (col: PreviewColumn): ColumnDef<QboPlanRow, unknown> => ({
  id: `data-${col.label}`,
  header: col.label,
  accessorFn: (row) => rawValue(row.data, col),
  meta: col.money ? { align: 'right', filter: 'money' } : undefined,
  cell: ({ row }) => cellValue(row.original.data, col),
});

export function filterRows(rows: QboPlanRow[], filter: PreviewFilter): QboPlanRow[] {
  if (filter === 'errors') return rows.filter((r) => r.errors.length);
  if (filter === 'warnings') return rows.filter((r) => r.warnings.length);
  return rows;
}

/** The check-step preview: one line per file row with the planned action, main fields and issues. */
export function PreviewTable({
  step,
  rows,
  filter,
}: {
  step: ImportStep;
  rows: QboPlanRow[];
  filter: PreviewFilter;
}) {
  const columns = useMemo<ColumnDef<QboPlanRow, unknown>[]>(
    () => [
      {
        id: 'row',
        header: 'Row #',
        accessorFn: (r) => r.row,
        meta: { width: '70px', align: 'right', filter: 'number' },
      },
      {
        id: 'key',
        header: 'Name / No.',
        accessorFn: (r) => r.key,
        cell: ({ row }) => row.original.key || '—',
      },
      {
        id: 'action',
        header: 'Action',
        accessorFn: (r) => (r.errors.length || !r.action ? "Won't import" : ACTION[r.action].label),
        meta: { filter: 'choice' },
        cell: ({ row }) => {
          const a = row.original.action;
          if (row.original.errors.length || !a) return <Badge tone="danger">Won't import</Badge>;
          return <Badge tone={ACTION[a].tone}>{ACTION[a].label}</Badge>;
        },
      },
      ...step.preview.map(dataColumn),
      {
        id: 'issues',
        header: 'Issues',
        accessorFn: (r) =>
          rowIssues(r, step)
            .map((i) => i.text)
            .join('; '),
        meta: { width: '34%' },
        cell: ({ row }) => <IssuesCell issues={rowIssues(row.original, step)} />,
      },
    ],
    [step],
  );
  return (
    <DataTable
      data={filterRows(rows, filter)}
      columns={columns}
      getRowId={(r) => String(r.row)}
      compact
      ariaLabel="Rows in your file"
      emptyMessage={filter === 'all' ? 'The file has no data rows.' : 'No rows with this kind of issue.'}
    />
  );
}
