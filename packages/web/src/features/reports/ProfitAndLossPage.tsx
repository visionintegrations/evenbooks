import { Fragment, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Mail,
  Printer,
  Save,
  SlidersHorizontal,
  StickyNote,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScheduleEmailButton } from '@/features/report-schedules';
import { Dialog, DialogTrigger, SheetContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { ORGANIZATIONS } from '@/mocks/fixtures/company';
import type { PnlAccountRow, PnlSection } from '@/mocks/fixtures/profit-and-loss';
import { CustomizePanel } from './CustomizePanel';
import { useReportPeriods } from './use-report-periods';
import {
  computePnl,
  DEFAULT_OPTIONS,
  formatReportAmount,
  percentChange,
  percentOf,
  rowTotal,
  sectionTotal,
  type Amounts,
  type ReportOptions,
} from './pnl';

/** Profit and Loss report viewer (spec 6.3) with the header bar, toolbar and Customize drawer. */
export function ProfitAndLossPage() {
  const { data: sections = [] } = useQuery(q.profitAndLoss());
  const periods = useReportPeriods();
  const toast = useToast();
  const [draft, setDraft] = useState<ReportOptions>(DEFAULT_OPTIONS);
  const [opts, setOpts] = useState<ReportOptions>(DEFAULT_OPTIONS);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const totals = computePnl(sections);
  const allCollapsed = collapsed.size > 0;

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
  };
  const collapseAll = () => {
    if (allCollapsed) setCollapsed(new Set());
    else
      setCollapsed(
        new Set(
          sections.flatMap((s) => [
            s.id,
            ...s.rows.filter((r) => r.children?.length).map((r) => `${s.id}/${r.account}`),
          ]),
        ),
      );
  };

  const fmt = (c: number) => formatReportAmount(c, opts);
  const valueCells = (a: Amounts, bold = false) => {
    const cells: ReactNode[] = [];
    const cls = (v: number) =>
      cn('num px-3 py-1 text-right', bold && 'font-semibold', opts.negativeRed && v < 0 && 'text-danger');
    cells.push(
      <td key="cur" className={cls(a.current)}>
        <a
          href="#drill"
          onClick={(e) => {
            e.preventDefault();
            toast('Drill-down to the transactions report arrives in Phase 3.', 'info');
          }}
          className="hover:text-primary hover:underline"
        >
          {fmt(a.current)}
        </a>
      </td>,
    );
    if (opts.percentOfIncome)
      cells.push(
        <td key="pi" className="num px-3 py-1 text-right text-muted">
          {percentOf(a.current, totals.income.current)}
        </td>,
      );
    if (opts.comparePrevious) {
      cells.push(
        <td key="prev" className={cls(a.previous)}>
          {fmt(a.previous)}
        </td>,
      );
      if (opts.compareDollarChange)
        cells.push(
          <td key="chg" className={cls(a.current - a.previous)}>
            {fmt(a.current - a.previous)}
          </td>,
        );
      if (opts.comparePercentChange)
        cells.push(
          <td key="pct" className="num px-3 py-1 text-right text-muted">
            {percentChange(a)}
          </td>,
        );
    }
    return cells;
  };

  const period = periods.find((p) => p.value === opts.period);
  const periodText =
    opts.from && opts.to ? `${formatDate(opts.from)} – ${formatDate(opts.to)}` : (period?.label ?? '');
  const headerCols: string[] = ['Total'];
  if (opts.percentOfIncome) headerCols.push('% of Income');
  if (opts.comparePrevious) {
    headerCols.push('Previous period');
    if (opts.compareDollarChange) headerCols.push('$ Change');
    if (opts.comparePercentChange) headerCols.push('% Change');
  }

  const visible = (a: Amounts) =>
    opts.showRows === 'all' || a.current !== 0 || (opts.comparePrevious && a.previous !== 0);

  const accountRow = (sectionId: string, r: PnlAccountRow, depth: number): ReactNode => {
    const key = `${sectionId}/${r.account}`;
    const total = rowTotal(r);
    if (!visible(total)) return null;
    if (r.children?.length) {
      const isCollapsed = collapsed.has(key);
      return (
        <Fragment key={key}>
          <tr className="hover:bg-surface-hover">
            <td className="py-1 pr-3" style={{ paddingLeft: 12 + depth * 20 }}>
              <button
                type="button"
                onClick={() => toggle(key)}
                aria-expanded={!isCollapsed}
                className="inline-flex items-center gap-1 hover:text-primary"
              >
                {isCollapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                {r.account}
              </button>
            </td>
            {isCollapsed ? valueCells(total) : headerCols.map((h) => <td key={h} />)}
          </tr>
          {!isCollapsed ? (
            <>
              {r.children.map((c) => accountRow(sectionId, c, depth + 1))}
              <tr className="hover:bg-surface-hover">
                <td className="py-1 pr-3 font-medium" style={{ paddingLeft: 12 + depth * 20 + 18 }}>
                  Total {r.account}
                </td>
                {valueCells(total, true).map((c, i) => (
                  <Fragment key={i}>{c}</Fragment>
                ))}
              </tr>
            </>
          ) : null}
        </Fragment>
      );
    }
    return (
      <tr key={key} className="hover:bg-surface-hover">
        <td className="py-1 pr-3" style={{ paddingLeft: 12 + depth * 20 + 18 }}>
          {r.account}
        </td>
        {valueCells(total)}
      </tr>
    );
  };

  const section = (s: PnlSection | undefined) => {
    if (!s) return null;
    const isCollapsed = collapsed.has(s.id);
    const total = sectionTotal(s);
    return (
      <Fragment key={s.id}>
        <tr className="hover:bg-surface-hover">
          <td className="py-1.5 pr-3 pl-3 font-semibold">
            <button
              type="button"
              onClick={() => toggle(s.id)}
              aria-expanded={!isCollapsed}
              className="inline-flex items-center gap-1 hover:text-primary"
            >
              {isCollapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              {s.title}
            </button>
          </td>
          {isCollapsed ? valueCells(total, true) : headerCols.map((h) => <td key={h} />)}
        </tr>
        {!isCollapsed ? (
          <>
            {s.rows.map((r) => accountRow(s.id, r, 1))}
            <tr className="border-t border-border hover:bg-surface-hover">
              <td className="py-1.5 pl-[30px] pr-3 font-semibold">Total {s.title}</td>
              {valueCells(total, true)}
            </tr>
          </>
        ) : null}
      </Fragment>
    );
  };

  const summary = (label: string, a: Amounts, strong = false) => (
    <tr
      className={cn('hover:bg-surface-hover', strong ? 'border-y-2 border-fg/70' : 'border-t border-border')}
    >
      <td className={cn('py-2 pl-3 pr-3', strong ? 'font-bold' : 'font-semibold')}>{label}</td>
      {valueCells(a, true)}
    </tr>
  );

  const byId = (id: PnlSection['id']) => sections.find((s) => s.id === id);

  return (
    <div className="mx-auto max-w-[1180px] px-6 py-5">
      <Link to="/reports" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
        <ChevronLeft className="size-4" /> Back to report list
      </Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Profit and Loss</h1>

      {/* Header bar: period, columns, rows, compare, basis, Run report */}
      <div className="mt-3 rounded-lg border border-border bg-surface p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="period">Report period</Label>
            <Select
              id="period"
              className="w-44"
              value={draft.period}
              onChange={(e) => {
                const p = periods.find((x) => x.value === e.target.value);
                setDraft({
                  ...draft,
                  period: e.target.value,
                  from: p?.from || draft.from,
                  to: p?.to || draft.to,
                });
              }}
            >
              {periods.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="from">From</Label>
            <Input
              id="from"
              type="date"
              className="w-36"
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value, period: 'custom' })}
            />
          </div>
          <div>
            <Label htmlFor="to">To</Label>
            <Input
              id="to"
              type="date"
              className="w-36"
              value={draft.to}
              onChange={(e) => setDraft({ ...draft, to: e.target.value, period: 'custom' })}
            />
          </div>
          <div>
            <Label htmlFor="cols">Display columns by</Label>
            <Select
              id="cols"
              className="w-36"
              value={draft.columns}
              onChange={(e) => setDraft({ ...draft, columns: e.target.value as ReportOptions['columns'] })}
            >
              <option value="total">Total only</option>
              <option value="months">Months</option>
              <option value="quarters">Quarters</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="rows">Rows to show</Label>
            <Select
              id="rows"
              className="w-60"
              value={draft.showRows}
              onChange={(e) => setDraft({ ...draft, showRows: e.target.value as ReportOptions['showRows'] })}
            >
              <option value="active">Active rows only</option>
              <option value="all">Every row</option>
              <option value="nonzero">Rows with amounts</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="compare">Comparison</Label>
            <Select
              id="compare"
              className="w-48"
              value={draft.comparePrevious ? 'previous' : 'none'}
              onChange={(e) => setDraft({ ...draft, comparePrevious: e.target.value === 'previous' })}
            >
              <option value="none">Select period</option>
              <option value="previous">Prior period</option>
            </Select>
          </div>
          <fieldset>
            <legend className="mb-1 block text-[13px] font-medium text-muted">Accounting method</legend>
            <div className="flex h-8 items-center gap-3 text-sm">
              {(['cash', 'accrual'] as const).map((m) => (
                <label key={m} className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="method"
                    checked={draft.method === m}
                    onChange={() => setDraft({ ...draft, method: m })}
                    className="size-4 accent-[var(--primary)]"
                  />
                  {m === 'cash' ? 'Cash' : 'Accrual'}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="ml-auto flex gap-2">
            <Dialog open={customizeOpen} onOpenChange={setCustomizeOpen}>
              <DialogTrigger asChild>
                <Button>
                  <SlidersHorizontal /> Customize
                </Button>
              </DialogTrigger>
              <SheetContent title="Customize report">
                <CustomizePanel
                  initial={draft}
                  onCancel={() => setCustomizeOpen(false)}
                  onRun={(o) => {
                    setDraft(o);
                    setOpts(o);
                    setCustomizeOpen(false);
                  }}
                />
              </SheetContent>
            </Dialog>
            <ScheduleEmailButton
              reportKey="profit-and-loss"
              options={{ period: opts.period, basis: opts.method }}
            />
            <Button readOnlyOk variant="primary" onClick={() => setOpts(draft)}>
              Run report
            </Button>
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="mt-4 flex items-center gap-1 rounded-t-lg border border-b-0 border-border bg-surface-2 px-3 py-2">
        <Button variant="ghost" size="sm" onClick={collapseAll}>
          {allCollapsed ? 'Expand' : 'Collapse'}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">
              Sort <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Default</DropdownMenuItem>
            <DropdownMenuItem>Total in ascending order</DropdownMenuItem>
            <DropdownMenuItem>Total in descending order</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="sm">
          <StickyNote /> Add notes
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Email">
            <Mail />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Print">
            <Printer />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" aria-label="Export">
                <Upload /> <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem>Export to spreadsheet (XLSX)</DropdownMenuItem>
              <DropdownMenuItem>Export to PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="sm"
            onClick={() => toast('Saved customizations arrive with the reports centre (Phase 3).', 'info')}
          >
            <Save /> Save as custom report
          </Button>
        </div>
      </div>

      {/* Report body */}
      <div className="rounded-b-lg border border-border bg-surface px-6 pb-8 pt-6 shadow-sm">
        <header className="text-center">
          {opts.showCompanyName ? <p className="text-lg font-semibold">{ORGANIZATIONS[0]?.name}</p> : null}
          {opts.showTitle ? <p className="text-[15px] font-semibold">Profit and Loss</p> : null}
          {opts.showPeriod ? <p className="text-sm text-muted">{periodText}</p> : null}
        </header>
        <table
          className="mx-auto mt-5 w-full max-w-[960px] text-sm [&_td:first-child]:whitespace-nowrap"
          aria-label="Profit and Loss"
        >
          <thead>
            <tr className="border-b-2 border-fg/70">
              <th scope="col" className="px-3 py-1.5 text-left" />
              {headerCols.map((h) => (
                <th
                  key={h}
                  scope="col"
                  className="w-32 px-3 py-1.5 text-right text-xs font-semibold uppercase tracking-wide"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section(byId('income'))}
            {section(byId('cogs'))}
            {summary('Gross Profit', totals.grossProfit)}
            {section(byId('expenses'))}
            {summary('Net Operating Income', totals.netOperatingIncome)}
            {section(byId('other_income'))}
            {section(byId('other_expenses'))}
            {summary('Net Other Income', totals.netOtherIncome)}
            {summary('Net Income', totals.netIncome, true)}
          </tbody>
        </table>
        <footer className="mt-6 text-center text-xs text-subtle">
          {opts.showBasis ? <span>{opts.method === 'accrual' ? 'Accrual basis' : 'Cash basis'}</span> : null}
          {opts.showBasis && opts.showPrepared ? ' · ' : null}
          {opts.showPrepared ? (
            <span>
              Prepared{' '}
              {new Date().toLocaleDateString('en-US', {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })}
            </span>
          ) : null}
          <span className="ml-2 rounded bg-warning-soft px-1.5 py-0.5 text-warning">Sample data</span>
        </footer>
      </div>
    </div>
  );
}
