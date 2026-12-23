import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Printer,
  Save,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { ScheduleEmailButton } from '@/features/report-schedules';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds, isSampleData } from '@/data/source';
import { cn } from '@/lib/cn';
import { formatDate, todayIso } from '@/lib/dates';
import { COLUMNS_BY_LABELS, reportDef, type ColumnsBy, type ReportDef } from './catalog';
import { PERIOD_PRESETS } from './periods';
import { useFiscalStartMonth } from './use-report-periods';
import {
  filterRows,
  headerGroups,
  toCsv,
  type CellValue,
  type ReportColumn,
  type ReportRow,
  type ReportTable,
} from './report-model';
import {
  BUDGET_PERIOD,
  defaultPeriod,
  drillHeader,
  REFERENCE_LABELS,
  resolveDates,
  toReportParams,
  transactionHref,
  type ReportSearch,
} from './viewer-search';

/** Display format for money cells: engine strings pass through, numbers get 2 decimals and separators. */
export function formatCell(value: CellValue, col: ReportColumn): string {
  if (value === null || value === '') return '';
  if (typeof value === 'number' && (col.type === 'money' || col.type === 'number')) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: col.type === 'money' ? 2 : 0,
      maximumFractionDigits: 2,
    });
  }
  if (col.type === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return formatDate(value.slice(0, 10));
  }
  if (col.key === 'transactionType' || col.key === 'referenceType') {
    return REFERENCE_LABELS[String(value)] ?? String(value);
  }
  return String(value);
}

function periodLabel(def: ReportDef, from: string, to: string): string {
  if (def.options.includes('asOf')) return `As of ${formatDate(to)}`;
  if (!from && !to) return 'All dates';
  if (!from) return `Through ${formatDate(to)}`;
  if (!to) return `Since ${formatDate(from)}`;
  return `${formatDate(from)} - ${formatDate(to)}`;
}

const DRILL_KEY = 'transaction-detail-by-account';

export function ReportViewerPage({ reportKey, search }: { reportKey: string; search: ReportSearch }) {
  const def = reportDef(reportKey);
  if (!def || !def.available) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <BackLink />
        <h1 className="mt-4 text-2xl font-semibold">Report not available</h1>
        <p className="mt-2 text-sm text-muted">
          {def ? `${def.name} is not available yet.` : 'We could not find this report.'}
        </p>
      </div>
    );
  }
  return <Viewer def={def} search={search} />;
}

function BackLink() {
  return (
    <Link to="/reports" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
      <ChevronLeft className="size-4" /> Back to report list
    </Link>
  );
}

function Viewer({ def, search }: { def: ReportDef; search: ReportSearch }) {
  const navigate = useNavigate();
  const toast = useToast();
  const today = todayIso();
  // Fiscal-year presets need the company's start month: hold the report until it has loaded.
  const fiscal = useFiscalStartMonth();
  // Budget reports (M7.4c) run one budget: the one in the URL, else the first budget.
  const isBudget = def.options.includes('budget');
  const budgets = useQuery({ ...q.budgets(), enabled: isBudget });
  const budget = isBudget
    ? (budgets.data?.find((b) => b.id === search.budgetId) ?? budgets.data?.[0])
    : undefined;
  const params = useMemo(
    () => ({
      ...toReportParams(def, search, today, fiscal.startMonth),
      ...(budget ? { budgetId: budget.id } : {}),
    }),
    [def, search, today, fiscal.startMonth, budget],
  );
  const title = search.drill ? 'Transaction Report' : def.name;
  const report = useQuery({
    ...q.report(def.key, title, params),
    enabled: !fiscal.loading && (!isBudget || !budgets.isPending),
  });
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [customizing, setCustomizing] = useState(false);
  const [saving, setSaving] = useState(false);

  const setSearch = (patch: Partial<ReportSearch>) =>
    void navigate({
      to: '/reports/$key',
      params: { key: def.key },
      search: { ...search, ...patch },
      replace: true,
    });

  // A drill-down runs the engine's drill query as-is, so its period and basis controls are hidden.
  const drill = search.drill ? drillHeader(search.drill) : null;
  const has = (o: ReportDef['options'][number]) =>
    drill && (o === 'period' || o === 'asOf' || o === 'basis') ? false : def.options.includes(o);
  const { from, to } = resolveDates(def, search, today, fiscal.startMonth);
  const period = drill
    ? drill.period
    : budget && !from && !to
      ? `${budget.name}: ${formatDate(budget.fromDate)} - ${formatDate(budget.toDate)}`
      : periodLabel(def, from, to);
  const presets = isBudget
    ? [{ value: BUDGET_PERIOD, label: 'Budget fiscal year' }, ...PERIOD_PRESETS]
    : PERIOD_PRESETS;
  const preset = search.period ?? (search.from || search.to ? 'custom' : defaultPeriod(def));
  const table = report.data;
  const rows = table ? filterRows(table.rows, table.columns, params.rows ?? 'active') : [];
  const basisLabel = drill
    ? drill.basis
    : params.basis
      ? params.basis === 'cash'
        ? 'Cash Basis'
        : 'Accrual Basis'
      : '';
  const header = [title, period, basisLabel].filter(Boolean);

  const exportCsv = () => {
    if (!table) return;
    const csv = toCsv({ ...table, rows }, header, formatCell);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${def.key}-${(drill ? drill.to : to) || today}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggle = (id: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const sectionIds = (rs: ReportRow[]): string[] =>
    rs.flatMap((r) => (r.children?.length ? [r.id, ...sectionIds(r.children)] : []));

  return (
    <div className="mx-auto max-w-6xl px-6 py-6 print:max-w-none print:p-0">
      <div className="print:hidden">
        <BackLink />
        <div className="mt-3 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-4">
          {isBudget ? (
            <div>
              <Label htmlFor="rp-budget">Budget</Label>
              <Select
                id="rp-budget"
                value={budget?.id ?? ''}
                onChange={(e) => setSearch({ budgetId: e.target.value || undefined })}
                className="w-56"
                disabled={!budgets.data?.length}
              >
                {budgets.data?.length ? null : <option value="">No budgets yet</option>}
                {(budgets.data ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} (FY{b.fiscalYear})
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {has('period') || has('asOf') ? (
            <div>
              <Label htmlFor="rp-period">{has('asOf') ? 'As of' : 'Report period'}</Label>
              <Select
                id="rp-period"
                value={preset}
                onChange={(e) => setSearch({ period: e.target.value, from: undefined, to: undefined })}
                className="w-52"
              >
                {presets.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {has('period') ? (
            <div>
              <Label htmlFor="rp-from">From</Label>
              <Input
                id="rp-from"
                type="date"
                value={from}
                onChange={(e) =>
                  setSearch({ period: 'custom', from: e.target.value || undefined, to: to || undefined })
                }
                className="w-40"
              />
            </div>
          ) : null}
          {has('period') || has('asOf') ? (
            <div>
              <Label htmlFor="rp-to">{has('asOf') ? 'Date' : 'To'}</Label>
              <Input
                id="rp-to"
                type="date"
                value={to}
                onChange={(e) =>
                  setSearch({ period: 'custom', from: from || undefined, to: e.target.value || undefined })
                }
                className="w-40"
              />
            </div>
          ) : null}
          {has('basis') ? (
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Accounting method</legend>
              <div className="flex gap-3 text-sm">
                {(['cash', 'accrual'] as const).map((b) => (
                  <label key={b} className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="rp-basis"
                      checked={(params.basis ?? 'accrual') === b}
                      onChange={() => setSearch({ basis: b })}
                    />
                    {b === 'cash' ? 'Cash' : 'Accrual'}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <div>
            <Label htmlFor="rp-rows">Rows to show</Label>
            <Select
              id="rp-rows"
              value={params.rows ?? 'active'}
              onChange={(e) => setSearch({ rows: e.target.value as ReportSearch['rows'] })}
              className="w-44"
            >
              <option value="active">Active rows</option>
              <option value="all">All rows</option>
              <option value="nonzero">Non-zero rows</option>
            </Select>
          </div>
          {def.columnsBy?.length ? (
            <div>
              <Label htmlFor="rp-columns">Display columns by</Label>
              <Select
                id="rp-columns"
                value={params.columns ?? 'total'}
                onChange={(e) =>
                  setSearch({
                    columns: e.target.value === 'total' ? undefined : (e.target.value as ColumnsBy),
                  })
                }
                className="w-40"
              >
                {def.columnsBy.map((c) => (
                  <option key={c} value={c}>
                    {COLUMNS_BY_LABELS[c]}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" onClick={() => setCustomizing(true)} disabled={Boolean(drill)}>
              <SlidersHorizontal className="size-4" /> Customize
            </Button>
            <Button
              variant="secondary"
              onClick={() => setSaving(true)}
              disabled={Boolean(search.drill) || def.saveable === false}
            >
              <Save className="size-4" /> Save as custom report
            </Button>
            {search.drill ? null : (
              <ScheduleEmailButton
                reportKey={def.key}
                savedId={search.saved}
                options={search as Record<string, unknown>}
              />
            )}
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between text-sm">
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => setCollapsed(collapsed.size ? new Set() : new Set(sectionIds(rows)))}
          >
            {collapsed.size ? 'Expand' : 'Collapse'}
          </button>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => window.print()} aria-label="Print">
              <Printer className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={exportCsv}
              aria-label="Export to CSV"
              disabled={!table}
            >
              <Upload className="size-4" />
            </Button>
          </div>
        </div>
      </div>

      <section className="mt-3 rounded-lg border border-border bg-surface px-6 py-6 print:border-0">
        <header className="text-center">
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="text-sm text-muted">{period}</p>
          {table?.sample || isSampleData() ? <Badge className="mt-2">Sample data</Badge> : null}
        </header>
        {report.isPending ? (
          <Loading className="py-10" label="Running report…" />
        ) : report.isError ? (
          <LoadError error={report.error} onRetry={() => void report.refetch()} className="mt-6" />
        ) : table ? (
          <>
            {table.truncated ? (
              <p
                role="alert"
                className="mt-4 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-center text-sm"
              >
                Partial report: {table.truncated.shown.toLocaleString('en-US')} of{' '}
                {table.truncated.total.toLocaleString('en-US')} lines shown, and the totals cover only those
                lines. Narrow the dates or filters to see everything.
              </p>
            ) : null}
            <ReportGrid table={{ ...table, rows }} collapsed={collapsed} onToggle={toggle} />
          </>
        ) : null}
        {table?.notice && !table.truncated ? (
          <p className="mt-4 text-center text-sm text-muted">{table.notice}</p>
        ) : null}
        {basisLabel ? (
          <p className="mt-6 text-center text-xs text-muted">
            {basisLabel} {new Date().toLocaleString('en-US')}
          </p>
        ) : null}
      </section>

      <Dialog open={customizing} onOpenChange={setCustomizing}>
        <SheetContent title="Customize report">
          <CustomizeFilters
            def={def}
            search={search}
            onApply={(patch) => (setSearch(patch), setCustomizing(false))}
          />
        </SheetContent>
      </Dialog>
      <Dialog open={saving} onOpenChange={setSaving}>
        <DialogContent title="Save report customizations">
          <SaveForm
            def={def}
            search={search}
            onDone={(id) => {
              setSaving(false);
              toast('Report saved to Custom reports.');
              setSearch({ saved: id });
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReportGrid({
  table,
  collapsed,
  onToggle,
}: {
  table: ReportTable;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
}) {
  if (!table.rows.length) {
    return <p className="py-10 text-center text-sm text-muted">There is no data for this report.</p>;
  }
  const render = (row: ReportRow, depth: number): ReactNode => {
    const isCollapsed = collapsed.has(row.id);
    const open = row.children?.length && !isCollapsed;
    const href = row.link ? transactionHref(row.link) : null;
    return (
      <Fragment key={row.id}>
        <tr
          className={cn(
            'border-b border-border/60',
            (row.kind === 'total' || row.kind === 'grand_total') && 'font-semibold',
            row.kind === 'grand_total' && 'border-t-2 border-fg/40',
            row.kind === 'section' && 'font-medium',
          )}
        >
          {table.columns.map((col, i) => {
            // A collapsed section shows its total on the header row.
            const totalRow = isCollapsed
              ? [...(row.children ?? [])].reverse().find((c) => c.kind === 'total')
              : undefined;
            const value =
              i > 0 && totalRow ? (totalRow.cells[col.key] ?? null) : (row.cells[col.key] ?? null);
            const text = formatCell(value, col);
            const drill = row.drill?.[col.key];
            const isNum = col.type === 'money' || col.type === 'number';
            return (
              <td
                key={col.key}
                className={cn('px-2 py-1.5 text-sm', isNum && 'text-right tabular-nums whitespace-nowrap')}
                style={i === 0 ? { paddingLeft: `${0.5 + depth * 1.25}rem` } : undefined}
              >
                {i === 0 && row.children?.length ? (
                  <button
                    type="button"
                    onClick={() => onToggle(row.id)}
                    className="mr-1 inline-flex align-middle text-muted print:hidden"
                    aria-label={isCollapsed ? `Expand ${text}` : `Collapse ${text}`}
                  >
                    {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                  </button>
                ) : null}
                {drill && text ? (
                  <Link
                    to="/reports/$key"
                    params={{ key: DRILL_KEY }}
                    search={{ drill }}
                    className="text-primary hover:underline"
                  >
                    {text}
                  </Link>
                ) : i === 0 && href ? (
                  <a href={href} className="text-primary hover:underline">
                    {text}
                  </a>
                ) : row.hints?.[col.key] ? (
                  <span title={row.hints[col.key]}>
                    <span aria-hidden>{text}</span>
                    <span className="sr-only">{row.hints[col.key]}</span>
                  </span>
                ) : (
                  text
                )}
              </td>
            );
          })}
        </tr>
        {open ? row.children?.map((c) => render(c, depth + 1)) : null}
      </Fragment>
    );
  };
  const groups = headerGroups(table.columns);
  return (
    <div className="mt-6 relative overflow-x-auto">
      <table className="w-full border-collapse" aria-label={table.title}>
        <thead>
          {groups ? (
            <tr>
              {groups.map((g, i) => (
                <th
                  key={`${g.label}-${i}`}
                  scope={g.label ? 'colgroup' : undefined}
                  colSpan={g.span}
                  className={cn(
                    'px-2 pt-1.5 text-center text-xs font-semibold text-muted',
                    g.label && 'border-b border-border',
                  )}
                >
                  {g.label}
                </th>
              ))}
            </tr>
          ) : null}
          <tr className="border-b-2 border-fg/40">
            {table.columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                aria-label={c.group ? `${c.group} ${c.label}` : undefined}
                className={cn(
                  'px-2 py-1.5 text-xs font-semibold uppercase text-muted',
                  c.type === 'money' || c.type === 'number' ? 'text-right' : 'text-left',
                )}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{table.rows.map((r) => render(r, 0))}</tbody>
      </table>
    </div>
  );
}

function MultiSelect({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: { id: string; name: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        multiple
        value={value}
        onChange={(e) => onChange(Array.from(e.target.selectedOptions, (o) => o.value))}
        className="h-28 w-full rounded-md border border-border bg-surface px-2 py-1 text-sm"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <p className="mt-1 text-xs text-muted">{value.length ? `${value.length} selected` : 'All'}</p>
    </div>
  );
}

function CustomizeFilters({
  def,
  search,
  onApply,
}: {
  def: ReportDef;
  search: ReportSearch;
  onApply: (patch: Partial<ReportSearch>) => void;
}) {
  const has = (o: ReportDef['options'][number]) => def.options.includes(o);
  const dims = useQuery(q.dimensions());
  const customers = useQuery({ ...q.customers(), enabled: has('customer') });
  const vendors = useQuery({ ...q.vendors(), enabled: has('vendor') });
  const [classIds, setClassIds] = useState(search.classIds ?? []);
  const [locationIds, setLocationIds] = useState(search.locationIds ?? []);
  const [contactIds, setContactIds] = useState(search.contactIds ?? []);
  const classes = dims.data?.classes;
  const locations = dims.data?.locations;
  const contacts = has('customer')
    ? (customers.data ?? []).map((c) => ({ id: c.id, name: c.displayName }))
    : (vendors.data ?? []).map((v) => ({ id: v.id, name: v.displayName }));
  const nothing =
    !(has('class') && classes?.enabled) &&
    !(has('location') && locations?.enabled) &&
    !has('customer') &&
    !has('vendor');
  return (
    <div className="space-y-4 p-1">
      <h3 className="font-semibold">Filter</h3>
      {nothing ? <p className="text-sm text-muted">This report has no filters.</p> : null}
      {has('customer') || has('vendor') ? (
        <MultiSelect
          id="cz-contacts"
          label={has('customer') ? 'Customer' : 'Vendor'}
          options={contacts}
          value={contactIds}
          onChange={setContactIds}
        />
      ) : null}
      {has('class') && classes?.enabled ? (
        <MultiSelect
          id="cz-class"
          label="Class"
          options={classes.options}
          value={classIds}
          onChange={setClassIds}
        />
      ) : null}
      {has('location') && locations?.enabled ? (
        <MultiSelect
          id="cz-location"
          label={locations.label}
          options={locations.options}
          value={locationIds}
          onChange={setLocationIds}
        />
      ) : null}
      <div className="flex justify-end gap-2 pt-2">
        <Button
          readOnlyOk
          variant="primary"
          onClick={() =>
            onApply({
              classIds: classIds.length ? classIds : undefined,
              locationIds: locationIds.length ? locationIds : undefined,
              contactIds: contactIds.length ? contactIds : undefined,
            })
          }
        >
          Run report
        </Button>
      </div>
    </div>
  );
}

function SaveForm({
  def,
  search,
  onDone,
}: {
  def: ReportDef;
  search: ReportSearch;
  onDone: (id: string) => void;
}) {
  const qc = useQueryClient();
  const saved = useQuery(q.savedReports());
  const existing = search.saved ? saved.data?.find((r) => r.id === search.saved) : undefined;
  const [name, setName] = useState(existing?.name ?? def.name);
  const { saved: _drop, drill: _drill, ...options } = search;
  const save = useMutation({
    mutationFn: () =>
      ds().saveReport(existing && existing.name === name.trim() ? existing.id : null, {
        name,
        reportType: def.key,
        options,
      }),
    onSuccess: ({ id }) => {
      void qc.invalidateQueries({ queryKey: ['reports', 'saved'] });
      onDone(id);
    },
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) save.mutate();
      }}
    >
      <div>
        <Label htmlFor="sr-name">Custom report name</Label>
        <Input
          id="sr-name"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>
      {save.isError ? (
        <p role="alert" className="text-sm text-danger">
          {save.error instanceof Error ? save.error.message : 'The report could not be saved.'}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
