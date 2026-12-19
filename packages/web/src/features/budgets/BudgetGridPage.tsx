import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { BudgetGrid } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { RenameBudgetDialog } from './BudgetDialogs';
import {
  applyPaste,
  cellOf,
  clearRow,
  copyAcross,
  dirtyCells,
  editText,
  gridTotals,
  groupAccounts,
  INTERVAL_LABELS,
  isBlock,
  moveFocus,
  parseCell,
  rowOrder,
  rowTotal,
  setCell,
  splitPreview,
  SUBDIVIDE_LABELS,
  valuesFromGrid,
  type GridValues,
} from './budget-grid';
import { budgetAbilities } from './budget-logic';

const route = getRouteApi('/app/budgets/$id');

/** `/budgets/$id`: the budget grid (P&L accounts × periods), one subdivision at a time. */
export function BudgetGridPage() {
  const { id } = route.useParams();
  const search = route.useSearch();
  return <BudgetGridView id={id} subdivision={search.subdivision ?? null} />;
}

export function BudgetGridView({ id, subdivision }: { id: string; subdivision: string | null }) {
  const grid = useQuery(q.budgetGrid(id, subdivision));
  return (
    <div className="px-6 py-5">
      <Link to="/budgets" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
        <ChevronLeft className="size-4" /> Back to budgets
      </Link>
      {grid.isError ? (
        <LoadError className="mt-6" error={grid.error} onRetry={() => void grid.refetch()} />
      ) : grid.isPending ? (
        <Loading label="Loading budget…" />
      ) : (
        <GridEditor key={`${id}:${grid.data.subdivisionId ?? ''}`} grid={grid.data} />
      )}
    </div>
  );
}

function GridEditor({ grid }: { grid: BudgetGrid }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const abilities = budgetAbilities(useCan());
  const editable = abilities.edit;
  const { budget, periods, accounts, subdivisions } = grid;

  const [original, setOriginal] = useState<GridValues>(() => valuesFromGrid(grid));
  const [values, setValues] = useState<GridValues>(original);
  const [editing, setEditing] = useState<{ row: number; col: number; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const refs = useRef(new Map<string, HTMLInputElement>());

  const rows = useMemo(() => rowOrder(accounts), [accounts]);
  const sections = useMemo(() => groupAccounts(accounts), [accounts]);
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r, i])), [rows]);
  const totals = gridTotals(values, accounts, periods);
  const changes = dirtyCells(original, values, rows, periods);
  const dirty = changes.length > 0;

  // Warn before the tab closes with unsaved amounts.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const focusCell = (row: number, col: number) => {
    const el = refs.current.get(`${row}:${col}`);
    el?.focus();
    el?.select();
  };

  const commit = (row: number, col: number, text: string) => {
    const accountId = rows[row];
    const period = periods[col];
    if (!accountId || !period) return;
    const cents = parseCell(text);
    if (cents === null) {
      setNotice(`“${text.trim()}” is not an amount, so the cell was left unchanged.`);
      return;
    }
    if (cents !== cellOf(values, accountId, period.key)) {
      setValues((v) => setCell(v, accountId, period.key, cents));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, row: number, col: number) => {
    const size = { rows: rows.length, cols: periods.length };
    const el = e.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    let dir: Parameters<typeof moveFocus>[1] | null = null;
    if (e.key === 'ArrowUp') dir = 'up';
    else if (e.key === 'ArrowDown') dir = 'down';
    else if (e.key === 'ArrowLeft' && (atStart || el.value === '')) dir = 'left';
    else if (e.key === 'ArrowRight' && (atEnd || el.value === '')) dir = 'right';
    else if (e.key === 'Enter') dir = e.shiftKey ? 'up' : 'down';
    else if (e.key === 'Tab') dir = e.shiftKey ? 'prev' : 'next';
    else if (e.key === 'Escape') {
      const accountId = rows[row];
      const period = periods[col];
      if (accountId && period)
        setEditing({ row, col, text: editText(cellOf(values, accountId, period.key)) });
      return;
    }
    if (!dir) return;
    const target = moveFocus({ row, col }, dir, size);
    if (!target) {
      // Enter on the last row still commits the cell.
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(row, col, el.value);
      }
      return;
    }
    e.preventDefault();
    focusCell(target.row, target.col);
  };

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>, row: number, col: number) => {
    const text = e.clipboardData.getData('text/plain');
    if (!isBlock(text)) return;
    e.preventDefault();
    const r = applyPaste(values, rows, periods, { row, col }, text);
    setValues(r.values);
    const accountId = rows[row];
    const period = periods[col];
    if (accountId && period)
      setEditing({ row, col, text: editText(cellOf(r.values, accountId, period.key)) });
    const parts = [`Pasted ${r.applied} ${r.applied === 1 ? 'amount' : 'amounts'}.`];
    if (r.invalid) parts.push(`${r.invalid} not understood as amounts were skipped.`);
    if (r.clipped) parts.push(`${r.clipped} fell outside the grid.`);
    setNotice(parts.join(' '));
  };

  const save = useMutation({
    mutationFn: () => ds().saveBudgetGrid(budget.id, grid.subdivisionId, changes),
    onSuccess: (next) => {
      const v = valuesFromGrid(next);
      setOriginal(v);
      setValues(v);
      queryClient.setQueryData(q.budgetGrid(budget.id, grid.subdivisionId).queryKey, next);
      void queryClient.invalidateQueries({ queryKey: ['budgets', 'list'] });
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      setNotice(null);
      toast(`Budget “${budget.name}” saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`);
    },
  });

  const rename = async (name: string) => {
    await ds().updateBudget(budget.id, { name });
    await queryClient.invalidateQueries({ queryKey: ['budgets'] });
    setRenaming(false);
    toast(`Budget renamed to “${name}”.`);
  };

  const switchSubdivision = (subdivision: string) => {
    if (dirty && !window.confirm('Discard the amounts you have not saved?')) return;
    void navigate({
      to: '/budgets/$id',
      params: { id: budget.id },
      search: { subdivision },
      replace: true,
    });
  };

  const preview =
    editing && budget.interval !== 'month'
      ? (() => {
          const period = periods[editing.col];
          const cents = parseCell(editing.text);
          if (!period || cents === null || cents === 0) return null;
          return `${period.label} is saved month by month: ${splitPreview(cents, period)
            .map((m) => `${m.month.slice(0, 7)} ${formatMoney(m.amount)}`)
            .join(', ')}.`;
        })()
      : null;

  const money = (cents: number) => (cents ? formatMoney(cents) : '');
  const subTitle = [
    `FY${budget.fiscalYear}`,
    INTERVAL_LABELS[budget.interval],
    budget.subdivideBy !== 'none' ? `Subdivided by ${SUBDIVIDE_LABELS[budget.subdivideBy]}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {budget.name} {sample ? <Badge tone="warning">Sample data</Badge> : null}
          </h1>
          <p className="text-sm text-muted">{subTitle}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {editable ? (
            <Button onClick={() => setRenaming(true)} disabled={save.isPending}>
              Rename
            </Button>
          ) : null}
          <Button asChild>
            <Link
              to="/reports/$key"
              params={{ key: 'budget-vs-actuals' }}
              search={{ budgetId: budget.id }}
              onClick={(e) => {
                if (dirty && !window.confirm('Leave without saving your changes?')) e.preventDefault();
              }}
            >
              Run budget vs. actuals
            </Link>
          </Button>
          {editable ? (
            <Button variant="cta" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          ) : null}
        </div>
      </div>

      {subdivisions.length ? (
        <div className="mt-4 flex items-center gap-2">
          <Label htmlFor="bg-subdivision" className="mb-0">
            Show budget for
          </Label>
          <Select
            id="bg-subdivision"
            className="w-64"
            value={grid.subdivisionId ?? ''}
            onChange={(e) => switchSubdivision(e.target.value)}
          >
            {subdivisions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}

      <div className="mt-3 min-h-5 text-sm" aria-live="polite">
        {save.isError ? (
          <p role="alert" className="text-danger">
            {errorMessage(save.error)}
          </p>
        ) : notice ? (
          <p className="text-muted">{notice}</p>
        ) : preview ? (
          <p className="text-muted">{preview}</p>
        ) : dirty ? (
          <p className="text-muted">
            {changes.length} unsaved {changes.length === 1 ? 'change' : 'changes'}
          </p>
        ) : editable ? (
          <p className="text-muted">
            Type amounts or paste a block from a spreadsheet. Arrow keys, Enter and Tab move between cells.
          </p>
        ) : null}
      </div>

      <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse text-sm" aria-label={`Budget ${budget.name}`}>
          <thead>
            <tr className="border-b border-border-strong bg-surface-hover">
              <th scope="col" className="sticky left-0 z-10 min-w-56 bg-surface-hover px-3 py-2 text-left">
                Account
              </th>
              {periods.map((p) => (
                <th key={p.key} scope="col" className="min-w-24 px-2 py-2 text-right font-semibold">
                  {p.label}
                </th>
              ))}
              <th scope="col" className="min-w-28 px-3 py-2 text-right font-semibold">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {sections.map((s) => (
              <Fragment key={s.key}>
                <tr className="border-b border-border">
                  <th
                    scope="rowgroup"
                    colSpan={periods.length + 2}
                    className="sticky left-0 bg-surface px-3 pb-1 pt-3 text-left font-semibold"
                  >
                    {s.label}
                  </th>
                </tr>
                {s.accounts.map((a) => {
                  const row = rowIndex.get(a.id) ?? 0;
                  const name = a.code ? `${a.code} ${a.name}` : a.name;
                  return (
                    <tr key={a.id} className="border-b border-border/60 hover:bg-surface-hover/50">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-surface px-3 py-0.5 text-left font-normal"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={cn(a.parentAccountId && 'pl-4')}>{name}</span>
                          {editable ? (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  tabIndex={-1}
                                  aria-label={`Row actions for ${name}`}
                                >
                                  <MoreHorizontal className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="start">
                                <DropdownMenuItem
                                  onSelect={() => setValues((v) => copyAcross(v, a.id, periods))}
                                >
                                  Copy first amount across the row
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => setValues((v) => clearRow(v, a.id, periods))}
                                >
                                  Clear row
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : null}
                        </div>
                      </th>
                      {periods.map((p, col) => {
                        const active = editing?.row === row && editing.col === col;
                        const v = cellOf(values, a.id, p.key);
                        const changed = v !== cellOf(original, a.id, p.key);
                        return (
                          <td key={p.key} className="px-1 py-0.5">
                            <input
                              ref={(el) => {
                                if (el) refs.current.set(`${row}:${col}`, el);
                                else refs.current.delete(`${row}:${col}`);
                              }}
                              type="text"
                              inputMode="decimal"
                              aria-label={`${name}, ${p.label}`}
                              readOnly={!editable}
                              value={active ? editing.text : money(v)}
                              onFocus={(e) => {
                                setEditing({ row, col, text: editable ? editText(v) : money(v) });
                                const el = e.currentTarget;
                                requestAnimationFrame(() => el.select());
                              }}
                              onChange={(e) => setEditing({ row, col, text: e.target.value })}
                              onBlur={(e) => {
                                if (editable) commit(row, col, e.currentTarget.value);
                                setEditing((cur) => (cur?.row === row && cur.col === col ? null : cur));
                              }}
                              onKeyDown={(e) => onKeyDown(e, row, col)}
                              onPaste={(e) => (editable ? onPaste(e, row, col) : undefined)}
                              className={cn(
                                'num h-7 w-full min-w-20 rounded-sm border border-transparent bg-transparent px-1.5 text-right outline-none hover:border-border focus:border-primary focus:bg-surface',
                                changed && 'bg-primary-soft',
                              )}
                            />
                          </td>
                        );
                      })}
                      <td className="num px-3 py-0.5 text-right">{money(rowTotal(values, a.id, periods))}</td>
                    </tr>
                  );
                })}
                <tr className="border-b border-border font-semibold">
                  <th scope="row" className="sticky left-0 bg-surface px-3 py-1.5 text-left">
                    Total {s.label.toLowerCase()}
                  </th>
                  {periods.map((p) => (
                    <td key={p.key} className="num px-2 py-1.5 text-right">
                      {formatMoney(totals.sections[s.key][p.key] ?? 0)}
                    </td>
                  ))}
                  <td className="num px-3 py-1.5 text-right">
                    {formatMoney(totals.sections[s.key].total ?? 0)}
                  </td>
                </tr>
              </Fragment>
            ))}
            <tr className="border-t-2 border-fg/40 font-semibold">
              <th scope="row" className="sticky left-0 bg-surface px-3 py-2 text-left">
                Net income
              </th>
              {periods.map((p) => (
                <td key={p.key} className="num px-2 py-2 text-right">
                  {formatMoney(totals.grand[p.key] ?? 0)}
                </td>
              ))}
              <td className="num px-3 py-2 text-right">{formatMoney(totals.grand.total ?? 0)}</td>
            </tr>
          </tbody>
        </table>
        {accounts.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-muted">
            There are no income or expense accounts to budget yet. Add them in the chart of accounts.
          </p>
        ) : null}
      </div>

      <RenameBudgetDialog open={renaming} name={budget.name} onOpenChange={setRenaming} onSave={rename} />
    </>
  );
}
