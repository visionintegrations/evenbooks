import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type Header,
  type Row,
  type RowSelectionState,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Checkbox } from './checkbox';
import { cn } from '@/lib/cn';
import {
  BLANK_CHOICE,
  describeFilter,
  inferFilterKind,
  isBlank,
  isFilterActive,
  matchesFilter,
  parseBound,
  type ColumnFilter,
  type FilterKind,
} from '@/lib/column-filters';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    align?: 'left' | 'right' | 'center';
    width?: string;
    /** Classes for the column's header, filter and body cells (e.g. hiding it on a phone). */
    className?: string;
    /** The column's filter control. Left out, it is chosen from the data (`inferFilterKind`). */
    filter?: FilterKind | false;
    /** The options of a choice filter when `data` is only one page: the values the server matches. */
    choices?: { value: string; label: string }[];
    /** What the filter matches, when it differs from the sort value (e.g. null for a blank cell). */
    filterValue?: (row: TData) => unknown;
    /** Names the filter when `header` is not a string. */
    filterLabel?: string;
  }
}

/** A list the page loaded at most `cap` rows of: with `loaded` at the cap, there may be more. */
export interface ListCap {
  loaded: number;
  cap: number;
  /** Plural, e.g. "bills". */
  noun: string;
}

/** Sorting and column filters held by the page and applied by the server to the whole list, before paging. */
export interface ServerView {
  sorting: SortingState;
  onSortingChange: (s: SortingState) => void;
  filters: Record<string, ColumnFilter>;
  onFiltersChange: (f: Record<string, ColumnFilter>) => void;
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
  /** Which rows `renderExpanded` has something for. All of them without it. */
  canExpand?: (row: T) => boolean;
  /** Off when the page pages the list itself (`data` is all the table shows). */
  pager?: boolean;
  expanded?: ExpandedState;
  onExpandedChange?: (e: ExpandedState) => void;
  onRowClick?: (row: T) => void;
  emptyMessage?: string;
  ariaLabel: string;
  /**
   * Server-side paging: `data` is one page the server returned (page is 1-based). The pager then shows the
   * server's position and total and asks for other pages through `onPage`.
   */
  serverPage?: {
    page: number;
    pageSize: number;
    total: number;
    onPage: (page: number) => void;
    /** Without it, headers sort only the loaded page and there are no column filters. */
    view?: ServerView;
  };
  /** Called with the ids of the rows on the visible page whenever they change (sort, page, data). */
  onPageRowIds?: (ids: string[]) => void;
  /**
   * Filter controls under the headers. On by default; turn off when `data` is only part of the list. With
   * `serverPage` they need `serverPage.view`, and show only on columns that declare `meta.filter`.
   */
  columnFilters?: boolean;
  /**
   * Called with the ids of the rows that match the column filters (all pages), or null when none is set, so
   * that a page can total what is shown. Pass a stable function.
   */
  onFilteredIds?: (ids: string[] | null) => void;
  /** Extra classes and test id of a body row. */
  rowProps?: (row: T) => { className?: string; 'data-testid'?: string };
  tableClassName?: string;
  /** Told whether a column sort or column filter is in use. Pass a stable function. */
  onViewChange?: (changed: boolean) => void;
  /** The capped lists `data` comes from. A notice says when sorting and filters cover only part of one. */
  caps?: ListCap[];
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
  canExpand,
  pager: showPager = true,
  expanded,
  onExpandedChange,
  onRowClick,
  emptyMessage = 'No results.',
  ariaLabel,
  serverPage,
  onPageRowIds,
  columnFilters = true,
  onFilteredIds,
  caps,
  rowProps,
  tableClassName,
  onViewChange,
}: DataTableProps<T>) {
  const view = serverPage?.view;
  const [localSorting, setLocalSorting] = useState<SortingState>([]);
  const sorting = view ? view.sorting : localSorting;
  const [localSelection, setLocalSelection] = useState<RowSelectionState>({});
  const [localExpanded, setLocalExpanded] = useState<ExpandedState>({});
  const selection = rowSelection ?? localSelection;
  const exp = expanded ?? localExpanded;
  const filterable = columnFilters && (!serverPage || Boolean(view));
  const [localFilters, setLocalFilters] = useState<Record<string, ColumnFilter>>({});
  const filters = view ? view.filters : localFilters;
  const setFilters = (next: Record<string, ColumnFilter>) =>
    view ? view.onFiltersChange(next) : setLocalFilters(next);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [unselected, setUnselected] = useState(0);
  // A hidden column's filter would hide rows with no control in sight, so it does not apply.
  // The table recomputes its rows whenever this array is a new one, so it changes only with its content.
  const filtersKey = JSON.stringify(
    filterable
      ? Object.entries(filters)
          .filter(([id, f]) => columnVisibility?.[id] !== false && isFilterActive(f))
          .map(([id, value]) => ({ id, value }))
      : [],
  );
  const activeFilters = useMemo(
    () => JSON.parse(filtersKey) as { id: string; value: ColumnFilter }[],
    [filtersKey],
  );
  const filtering = activeFilters.length > 0;
  const setSelection = (next: RowSelectionState) => {
    if (onRowSelectionChange) onRowSelectionChange(next);
    else setLocalSelection(next);
  };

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
    state: {
      sorting,
      rowSelection: selection,
      columnVisibility,
      expanded: exp,
      columnFilters: activeFilters,
    },
    defaultColumn: {
      filterFn: (row: Row<T>, id: string, filter: ColumnFilter): boolean => {
        const get: ((row: T) => unknown) | undefined = table.getColumn(id)?.columnDef.meta?.filterValue;
        return matchesFilter(filter, get ? get(row.original) : row.getValue(id));
      },
    },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      if (view) view.onSortingChange(next);
      else {
        setLocalSorting(next);
        table.setPageIndex(0);
      }
    },
    ...(view ? { manualSorting: true, manualFiltering: true, enableMultiSort: false } : {}),
    // The built-in reset runs whenever `data` is a new array, and re-renders: a page that builds `data` while
    // rendering would loop for ever. The page is reset below, and on sort and filter changes.
    autoResetPageIndex: false,
    onRowSelectionChange: (updater) => {
      setUnselected(0);
      setSelection(typeof updater === 'function' ? updater(selection) : updater);
    },
    onExpandedChange: (updater) => {
      const next = typeof updater === 'function' ? updater(exp) : updater;
      if (onExpandedChange) onExpandedChange(next);
      else setLocalExpanded(next);
    },
    getRowCanExpand: (row) => Boolean(renderExpanded) && (canExpand?.(row.original) ?? true),
    enableRowSelection: Boolean(selectable),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: {
      pagination: {
        pageSize: serverPage ? Math.max(data.length, 1) : showPager ? pageSize : Number.MAX_SAFE_INTEGER,
        pageIndex: 0,
      },
    },
    ...(serverPage ? { manualPagination: true } : {}),
  });

  // Other rows (search, tab, new data) start at the first page.
  const rowsKey = serverPage ? '' : JSON.stringify(data.map(getRowId));
  useEffect(() => {
    if (!serverPage && table.getState().pagination.pageIndex) table.setPageIndex(0);
    // Only when the rows change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsKey]);

  const { pageIndex } = table.getState().pagination;
  const size = serverPage?.pageSize ?? pageSize;
  const index = serverPage ? serverPage.page - 1 : pageIndex;
  const matching = table.getFilteredRowModel().rows;
  const total = serverPage?.total ?? matching.length;
  const from = total === 0 ? 0 : index * size + 1;
  const to = Math.min(total, (index + 1) * size);
  const lastIndex = Math.max(0, Math.ceil(total / size) - 1);
  const pager = serverPage
    ? {
        canPrev: index > 0,
        canNext: index < lastIndex,
        first: () => serverPage.onPage(1),
        prev: () => serverPage.onPage(index),
        next: () => serverPage.onPage(index + 2),
        last: () => serverPage.onPage(lastIndex + 1),
      }
    : {
        canPrev: table.getCanPreviousPage(),
        canNext: table.getCanNextPage(),
        first: () => table.firstPage(),
        prev: () => table.previousPage(),
        next: () => table.nextPage(),
        last: () => table.lastPage(),
      };
  // A string key, so the callback runs only when the visible ids really change.
  const pageIds = JSON.stringify(table.getRowModel().rows.map((r) => r.id));
  useEffect(() => {
    onPageRowIds?.(JSON.parse(pageIds) as string[]);
  }, [pageIds, onPageRowIds]);
  // Bulk actions act on the selection, so a row the filters (or the page's own search) hide leaves it.
  const shownIds = new Set(matching.map((r) => r.id));
  const hidden =
    selectable && !serverPage
      ? JSON.stringify(Object.keys(selection).filter((id) => selection[id] && !shownIds.has(id)))
      : '[]';
  useEffect(() => {
    const ids = JSON.parse(hidden) as string[];
    if (!ids.length) return;
    setUnselected(ids.length);
    setSelection(Object.fromEntries(Object.entries(selection).filter(([id]) => !ids.includes(id))));
    // Only when the set of hidden selected rows changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);
  // A string key, as for the page ids below.
  const matchIds = JSON.stringify(filtering ? matching.map((r) => r.id) : null);
  useEffect(() => {
    onFilteredIds?.(JSON.parse(matchIds) as string[] | null);
  }, [matchIds, onFilteredIds]);
  const viewChanged = filtering || sorting.length > 0;
  useEffect(() => {
    onViewChange?.(viewChanged);
  }, [viewChanged, onViewChange]);
  const clearFilters = () => {
    setFilters({});
    setUnselected(0);
  };

  const filterControl = (header: Header<T, unknown>) => {
    const column = header.column;
    const { meta, header: title, enableColumnFilter } = column.columnDef;
    // Action and checkbox columns have no value to filter on.
    if (!column.accessorFn || enableColumnFilter === false) return null;
    if (view && !meta?.filter) return null;
    const current = filters[column.id];
    const values = table
      .getCoreRowModel()
      .rows.map((r) => (meta?.filterValue ? meta.filterValue(r.original) : r.getValue(column.id)));
    // A filter in use keeps its control, whatever the rows the page passes now look like.
    const kind = current?.kind ?? inferFilterKind(values, meta?.filter, meta?.align);
    if (!kind) return null;
    const label = `Filter ${meta?.filterLabel ?? (typeof title === 'string' ? title : column.id)}`;
    const set = (next: ColumnFilter) => {
      setFilters({ ...filters, [column.id]: next });
      if (!view) table.setPageIndex(0);
    };
    const box =
      'h-7 w-full min-w-[5.5rem] rounded-sm border border-border-strong bg-surface px-1.5 text-xs font-normal text-fg outline-none focus:border-primary';

    if (kind === 'choice') {
      const value = current && 'value' in current ? current.value : '';
      const options =
        meta?.choices ??
        [...new Set([...values.map((v) => String(v ?? '')), value])]
          .filter((o) => o && o !== BLANK_CHOICE)
          .sort()
          .map((o) => ({ value: o, label: o }));
      const blanks = !meta?.choices && (value === BLANK_CHOICE || values.some(isBlank));
      return (
        <select
          aria-label={label}
          className={box}
          value={value}
          onChange={(e) => set({ kind, value: e.target.value })}
        >
          <option value="">All</option>
          {blanks ? <option value={BLANK_CHOICE}>(Blank)</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    if (kind === 'text') {
      return (
        <input
          type="text"
          aria-label={label}
          placeholder="Contains"
          className={box}
          value={current && 'value' in current ? current.value : ''}
          onChange={(e) => set({ kind, value: e.target.value })}
        />
      );
    }
    const range = current && 'from' in current ? current : { kind, from: '', to: '' };
    return (
      <div className="flex flex-col gap-1">
        {(['from', 'to'] as const).map((end) => {
          const invalid =
            kind !== 'date' && range[end].trim() !== '' && parseBound(kind, range[end]) === null;
          return (
            <input
              key={end}
              type={kind === 'date' ? 'date' : 'text'}
              // A phone's decimal keypad has no colon for h:mm.
              inputMode={kind === 'date' || kind === 'duration' ? undefined : 'decimal'}
              aria-label={`${label} ${end}`}
              aria-invalid={invalid || undefined}
              placeholder={end === 'from' ? 'From' : 'To'}
              className={cn(
                box,
                meta?.align === 'right' && 'text-right',
                invalid && 'border-danger',
                kind === 'date' && 'min-w-[8.25rem]',
              )}
              value={range[end]}
              onChange={(e) => set({ ...range, kind, [end]: e.target.value })}
            />
          );
        })}
      </div>
    );
  };
  const controls = filterable
    ? (table
        .getHeaderGroups()
        .at(-1)
        ?.headers.map((h) => [h.id, filterControl(h)] as const) ?? [])
    : [];
  const hasControls = controls.some(([, control]) => control !== null);

  // On a phone the table is wider than the screen and scrolls sideways. The inline editor must not scroll with it:
  // it is pinned to the left edge at the width of the visible box (--dt-view), so every label and field shows.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewWidth, setViewWidth] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !renderExpanded) return;
    const measure = () => setViewWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [renderExpanded]);
  const capped = serverPage ? [] : (caps ?? []).filter((c) => c.loaded >= c.cap);
  const filterNames = activeFilters.map(({ id, value }) => {
    const def = table.getColumn(id)?.columnDef;
    const title = def?.meta?.filterLabel ?? (typeof def?.header === 'string' ? def.header : id);
    const choice = 'value' in value && def?.meta?.choices?.find((c) => c.value === value.value);
    return describeFilter(title, choice ? { ...value, value: choice.label } : value);
  });
  const cellPad = compact ? 'px-3 py-1' : 'px-3 py-2';
  const visibleCount = table.getVisibleLeafColumns().length;

  return (
    <div>
      {capped.length ? (
        <p
          role="status"
          aria-label="Partial list"
          className="mb-2 rounded-md border border-border bg-surface px-4 py-2 text-sm"
        >
          Sorting and filters cover only the first{' '}
          {capped.map((c) => `${c.cap.toLocaleString('en-US')} ${c.noun}`).join(' and the first ')}. There may
          be more that are not shown here.
        </p>
      ) : null}
      {hasControls || filtering || unselected ? (
        <div
          className={cn(
            'mb-2 flex flex-wrap items-center gap-3 text-[13px] print:mb-1',
            !filtering && !unselected && 'md:hidden print:hidden',
          )}
        >
          {hasControls ? (
            <button
              type="button"
              aria-expanded={filtersOpen}
              className="rounded-sm border border-border-strong px-2 py-1 md:hidden print:hidden"
              onClick={() => setFiltersOpen((o) => !o)}
            >
              Filters
            </button>
          ) : null}
          {filtering ? (
            <>
              <span role="status" className="num text-muted">
                {view ? `${total} rows match` : `${matching.length} of ${data.length} rows match`}
              </span>
              <span className="hidden print:inline">Filtered by {filterNames.join('; ')}.</span>
              <button
                type="button"
                className="text-primary hover:underline print:hidden"
                onClick={clearFilters}
              >
                Clear filters
              </button>
            </>
          ) : null}
          {unselected ? (
            <span role="status" className="text-muted print:hidden">
              {unselected === 1
                ? '1 selected row is no longer shown and was unselected.'
                : `${unselected} selected rows are no longer shown and were unselected.`}
            </span>
          ) : null}
        </div>
      ) : null}
      <div ref={scrollRef} className="relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className={cn('w-full border-collapse text-sm', tableClassName)} aria-label={ariaLabel}>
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
                        meta?.className,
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
            {hasControls ? (
              <tr
                className={cn(
                  'border-b border-border bg-surface-2 align-top print:hidden',
                  !filtersOpen && 'max-md:hidden',
                )}
              >
                {controls.map(([id, control]) => (
                  <td key={id} className={cn('px-2 py-1', table.getColumn(id)?.columnDef.meta?.className)}>
                    {control}
                  </td>
                ))}
              </tr>
            ) : null}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={visibleCount} className="px-3 py-10 text-center text-muted">
                  {filtering && (view || data.length) ? 'No rows match the column filters.' : emptyMessage}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <Fragment key={row.id}>
                  <tr
                    data-testid={rowProps?.(row.original)['data-testid']}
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
                      rowProps?.(row.original).className,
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
                            meta?.className,
                          )}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                  {row.getIsExpanded() && row.getCanExpand() && renderExpanded ? (
                    <tr className="border-b border-border bg-surface-2">
                      <td colSpan={visibleCount} className="px-3 pb-4 pt-1 max-md:p-0">
                        <div
                          className="max-md:sticky max-md:left-0 max-md:box-border max-md:w-[var(--dt-view,100%)] max-md:px-3 max-md:pb-4 max-md:pt-1"
                          style={viewWidth ? ({ '--dt-view': `${viewWidth}px` } as CSSProperties) : undefined}
                        >
                          {renderExpanded(row)}
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
      {showPager ? (
        <nav
          aria-label="Pagination"
          className="mt-2 flex items-center justify-end gap-3 text-[13px] text-muted"
        >
          <button
            type="button"
            className="hover:text-fg disabled:opacity-40"
            disabled={!pager.canPrev}
            onClick={pager.first}
          >
            First
          </button>
          <button
            type="button"
            className="hover:text-fg disabled:opacity-40"
            disabled={!pager.canPrev}
            onClick={pager.prev}
          >
            Previous
          </button>
          <span className="num text-fg">
            {from}–{to} of {total}
          </span>
          <button
            type="button"
            className="hover:text-fg disabled:opacity-40"
            disabled={!pager.canNext}
            onClick={pager.next}
          >
            Next
          </button>
          <button
            type="button"
            className="hover:text-fg disabled:opacity-40"
            disabled={!pager.canNext}
            onClick={pager.last}
          >
            Last
          </button>
        </nav>
      ) : null}
    </div>
  );
}
