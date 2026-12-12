import { Fragment, useState, type ReactNode } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type Row,
  type RowSelectionState,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Checkbox } from './checkbox';
import { cn } from '@/lib/cn';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    align?: 'left' | 'right' | 'center';
    width?: string;
  }
}

export interface DataTableProps<T> {
  data: T[];
  columns: ColumnDef<T, unknown>[];
  getRowId: (row: T) => string;
  selectable?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: (s: RowSelectionState) => void;
  columnVisibility?: VisibilityState;
  pageSize?: number;
  compact?: boolean;
  /** Inline editor under a row (bank feed). */
  renderExpanded?: (row: Row<T>) => ReactNode;
  expanded?: ExpandedState;
  onExpandedChange?: (e: ExpandedState) => void;
  onRowClick?: (row: T) => void;
  emptyMessage?: string;
  ariaLabel: string;
}

/**
 * Dense list table shared by every list page (spec 4.0): checkbox column, sortable headers,
 * right-aligned money, QBO-style pager (First · Previous · 1–50 of N · Next · Last).
 */
export function DataTable<T>({
  data,
  columns,
  getRowId,
  selectable,
  rowSelection,
  onRowSelectionChange,
  columnVisibility,
  pageSize = 50,
  compact,
  renderExpanded,
  expanded,
  onExpandedChange,
  onRowClick,
  emptyMessage = 'No results.',
  ariaLabel,
}: DataTableProps<T>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [localSelection, setLocalSelection] = useState<RowSelectionState>({});
  const [localExpanded, setLocalExpanded] = useState<ExpandedState>({});
  const selection = rowSelection ?? localSelection;
  const exp = expanded ?? localExpanded;

  const selectColumn: ColumnDef<T, unknown> = {
    id: '__select',
    meta: { width: '36px' },
    enableSorting: false,
    header: ({ table }) => (
      <Checkbox
        aria-label="Select all rows"
        checked={
          table.getIsAllPageRowsSelected()
            ? true
            : table.getIsSomePageRowsSelected()
              ? 'indeterminate'
              : false
        }
        onCheckedChange={(v) => table.toggleAllPageRowsSelected(v === true)}
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        aria-label="Select row"
        checked={row.getIsSelected()}
        onCheckedChange={(v) => row.toggleSelected(v === true)}
        onClick={(e) => e.stopPropagation()}
      />
    ),
  };

  const table = useReactTable({
    data,
    columns: selectable ? [selectColumn, ...columns] : columns,
    getRowId,
    state: { sorting, rowSelection: selection, columnVisibility, expanded: exp },
    onSortingChange: setSorting,
    onRowSelectionChange: (updater) => {
      const next = typeof updater === 'function' ? updater(selection) : updater;
      if (onRowSelectionChange) onRowSelectionChange(next);
      else setLocalSelection(next);
    },
    onExpandedChange: (updater) => {
      const next = typeof updater === 'function' ? updater(exp) : updater;
      if (onExpandedChange) onExpandedChange(next);
      else setLocalExpanded(next);
    },
    getRowCanExpand: () => Boolean(renderExpanded),
    enableRowSelection: Boolean(selectable),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize, pageIndex: 0 } },
  });

  const { pageIndex } = table.getState().pagination;
  const total = data.length;
  const from = total === 0 ? 0 : pageIndex * pageSize + 1;
  const to = Math.min(total, (pageIndex + 1) * pageSize);
  const cellPad = compact ? 'px-3 py-1' : 'px-3 py-2';
  const visibleCount = table.getVisibleLeafColumns().length;

  return (
    <div>
      <div className="overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse text-sm" aria-label={ariaLabel}>
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-border bg-surface-2">
                {hg.headers.map((header) => {
                  const meta = header.column.columnDef.meta;
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort();
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      style={{ width: meta?.width }}
                      aria-sort={
                        sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                      }
                      className={cn(
                        'h-9 px-3 text-xs font-semibold uppercase tracking-wide text-muted',
                        meta?.align === 'right'
                          ? 'text-right'
                          : meta?.align === 'center'
                            ? 'text-center'
                            : 'text-left',
                      )}
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn(
                            'inline-flex items-center gap-1 uppercase hover:text-fg',
                            meta?.align === 'right' && 'flex-row-reverse',
                          )}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted === 'asc' ? (
                            <ArrowUp className="size-3" />
                          ) : sorted === 'desc' ? (
                            <ArrowDown className="size-3" />
                          ) : null}
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={visibleCount} className="px-3 py-10 text-center text-muted">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <Fragment key={row.id}>
                  <tr
                    data-state={row.getIsSelected() ? 'selected' : undefined}
                    onClick={
                      onRowClick
                        ? () => onRowClick(row.original)
                        : renderExpanded
                          ? (e) => {
                              // Clicking a row opens its inline editor, but not when the click was on a control.
                              if (
                                (e.target as HTMLElement).closest(
                                  'button,a,input,select,textarea,[role="checkbox"]',
                                )
                              )
                                return;
                              row.toggleExpanded();
                            }
                          : undefined
                    }
                    className={cn(
                      'border-b border-border last:border-b-0 hover:bg-surface-hover data-[state=selected]:bg-primary-soft/60',
                      (onRowClick || renderExpanded) && 'cursor-pointer',
                      row.getIsExpanded() && 'bg-surface-2',
                    )}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const meta = cell.column.columnDef.meta;
                      return (
                        <td
                          key={cell.id}
                          className={cn(
                            cellPad,
                            'align-middle',
                            meta?.align === 'right'
                              ? 'text-right'
                              : meta?.align === 'center'
                                ? 'text-center'
                                : '',
                          )}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                  {row.getIsExpanded() && renderExpanded ? (
                    <tr className="border-b border-border bg-surface-2">
                      <td colSpan={visibleCount} className="px-3 pb-4 pt-1">
                        {renderExpanded(row)}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
      <nav
        aria-label="Pagination"
        className="mt-2 flex items-center justify-end gap-3 text-[13px] text-muted"
      >
        <button
          type="button"
          className="hover:text-fg disabled:opacity-40"
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.firstPage()}
        >
          First
        </button>
        <button
          type="button"
          className="hover:text-fg disabled:opacity-40"
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.previousPage()}
        >
          Previous
        </button>
        <span className="num text-fg">
          {from}–{to} of {total}
        </span>
        <button
          type="button"
          className="hover:text-fg disabled:opacity-40"
          disabled={!table.getCanNextPage()}
          onClick={() => table.nextPage()}
        >
          Next
        </button>
        <button
          type="button"
          className="hover:text-fg disabled:opacity-40"
          disabled={!table.getCanNextPage()}
          onClick={() => table.lastPage()}
        >
          Last
        </button>
      </nav>
    </div>
  );
}
