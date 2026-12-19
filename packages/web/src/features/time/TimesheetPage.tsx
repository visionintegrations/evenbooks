/**
 * Weekly timesheet (UX spec 3.18): Name and week, then rows of Customer/Project, Service, Billable + rate,
 * Description and one cell per day, with row, day and week totals. Saves the whole week at once.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PROJECT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { addDays, formatDate, fromIso, todayIso } from '@/lib/dates';
import { useCan } from '@/lib/permissions';
import { defaultBillRate, formatDuration, projectAbilities } from './time-logic';
import { rateInputText } from '@/lib/rate';
import {
  blankRow,
  cellMinutes,
  dayTotals,
  fromTimesheet,
  gridError,
  rowLocked,
  rowMinutes,
  toTimesheetInput,
  weekTotal,
  type GridRow,
} from './timesheet-grid';
import { parseWorker, serviceItems, useTimeLookups, workerOptions } from './use-time-lookups';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function TimesheetPage() {
  const search = useSearch({ strict: false }) as { worker?: string; week?: string };
  const navigate = useNavigate();
  const router = useRouter();
  const sample = useIsSampleData();
  const can = projectAbilities(useCan());
  const lookups = useTimeLookups();
  const settings = useQuery(q.projectSettings());
  const [worker, setWorker] = useState(search.worker ?? '');
  const [weekOf, setWeekOf] = useState(search.week ?? todayIso());
  const w = parseWorker(worker);
  const sheet = useQuery(q.timesheet(w?.workerType ?? 'employee', w?.workerId ?? '', weekOf));
  const workers = useMemo(
    () => workerOptions(lookups.employees, lookups.vendors, worker),
    [lookups.employees, lookups.vendors, worker],
  );

  const close = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/time' });
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <CalendarDays className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">Weekly timesheet</h1>
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>
      <div className="flex flex-wrap items-end gap-4 border-b border-border bg-surface px-5 py-3">
        <div className="w-72">
          <Label htmlFor="ts-worker">Name</Label>
          <Combobox
            id="ts-worker"
            ariaLabel="Name"
            placeholder="Choose an employee or vendor"
            options={workers}
            value={worker}
            onChange={setWorker}
          />
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Week">
          <Button
            aria-label="Previous week"
            onClick={() => setWeekOf(addDays(sheet.data?.weekDates[0] ?? weekOf, -7))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="num min-w-56 px-2 text-center text-sm" data-testid="ts-week">
            {sheet.data
              ? `${formatDate(sheet.data.weekDates[0]!)} – ${formatDate(sheet.data.weekDates[6]!)}`
              : formatDate(weekOf)}
          </span>
          <Button
            aria-label="Next week"
            onClick={() => setWeekOf(addDays(sheet.data?.weekDates[0] ?? weekOf, 7))}
          >
            <ChevronRight className="size-4" />
          </Button>
          <Button variant="ghost" onClick={() => setWeekOf(todayIso())}>
            This week
          </Button>
        </div>
      </div>
      {!w ? (
        <p className="px-5 py-8 text-sm text-muted">Choose a name to enter their week.</p>
      ) : sheet.isError ? (
        <LoadError className="m-5" error={sheet.error} onRetry={() => void sheet.refetch()} />
      ) : !sheet.data ? (
        <Loading label="Loading the week…" />
      ) : (
        <TimesheetGrid
          key={`${worker}|${sheet.data.weekDates[0]}|${sheet.dataUpdatedAt}`}
          worker={w}
          weekDates={sheet.data.weekDates}
          initial={fromTimesheet(sheet.data, settings.data?.timeBillableByDefault ?? false)}
          lookups={lookups}
          canSave={can.timeEdit || can.timeCreate}
          billableByDefault={settings.data?.timeBillableByDefault ?? false}
          onClose={close}
        />
      )}
    </div>
  );
}

function TimesheetGrid({
  worker,
  weekDates,
  initial,
  lookups,
  canSave,
  billableByDefault,
  onClose,
}: {
  worker: { workerType: 'employee' | 'vendor'; workerId: string };
  weekDates: string[];
  initial: GridRow[];
  lookups: ReturnType<typeof useTimeLookups>;
  canSave: boolean;
  billableByDefault: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const days = dayTotals(rows, weekDates.length);
  const services = useMemo(
    () => serviceItems(lookups.items).map((i) => ({ value: i.id, label: i.name, sub: i.sku })),
    [lookups.items],
  );
  const cpOptions = useMemo(() => {
    const keep = initial.map((r) => r.customerProject).find((v) => v.startsWith('p:'));
    return lookups.customerProjectOptions(keep ? keep.slice(2) : null);
  }, [lookups, initial]);

  useEffect(() => setError(null), [rows]);

  const setRow = (i: number, patch: Partial<GridRow>) => {
    setRows((rs) => {
      const next = rs.map((r, n) => (n === i ? { ...r, ...patch } : r));
      // Keep one blank row at the end to type into.
      if (i === next.length - 1) next.push(blankRow(weekDates.length, billableByDefault));
      if (patch.billable && !next[i]!.rate) {
        const emp =
          worker.workerType === 'employee'
            ? lookups.employees.find((e) => e.id === worker.workerId)
            : undefined;
        const item = lookups.items.find((x) => x.id === next[i]!.itemId);
        const dflt = defaultBillRate(worker.workerType, emp, item);
        if (dflt !== null) next[i] = { ...next[i]!, rate: rateInputText(dflt) };
      }
      return next;
    });
  };
  const setCell = (i: number, d: number, text: string) =>
    setRow(i, { cells: rows[i]!.cells.map((c, n) => (n === d ? { ...c, text } : c)) });

  const removeRow = (i: number) => {
    const r = rows[i]!;
    if (r.cells.some((c) => c.locked)) return setError('This row has billed time, so it can’t be removed.');
    // Saved cells are cleared (sent as 0 minutes) rather than dropped, so the engine deletes them.
    if (r.cells.some((c) => c.id)) {
      setRows((rs) =>
        rs.map((x, n) =>
          n === i
            ? { ...x, cells: x.cells.map((c) => ({ ...c, text: '' })), customerProject: x.customerProject }
            : x,
        ),
      );
    } else setRows((rs) => (rs.length > 1 ? rs.filter((_, n) => n !== i) : rs));
  };

  const save = async () => {
    const problem = gridError(rows, days);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await ds().saveTimesheet(toTimesheetInput(rows, weekDates, worker, lookups.projects));
      await Promise.all(PROJECT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`Timesheet saved (${formatDuration(weekTotal(rows))}).`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
        <table className="w-full min-w-[1100px] text-sm" aria-label="Timesheet">
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
              <th className="w-8 py-1.5">#</th>
              <th className="w-60 py-1.5">Customer/Project</th>
              <th className="w-48 py-1.5">Service</th>
              <th className="w-36 py-1.5">Billable (/hr)</th>
              <th className="py-1.5">Description</th>
              {weekDates.map((d) => (
                <th key={d} className="w-16 py-1.5 text-right">
                  {DAY[fromIso(d).getDay()]}
                  <div className="num font-normal normal-case">{d.slice(5).replace('-', '/')}</div>
                </th>
              ))}
              <th className="w-16 py-1.5 text-right">Total</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              // Billed time locks the row's customer, service, billable flag and rate (engine rule).
              const locked = rowLocked(r);
              return (
                <tr key={r.key} className="border-b border-border align-top">
                  <td className="num py-1 text-muted">{i + 1}</td>
                  <td className="py-1 pr-2">
                    <fieldset disabled={locked} className="contents">
                      <Combobox
                        ariaLabel={`Customer/Project, row ${i + 1}`}
                        options={cpOptions}
                        value={r.customerProject}
                        onChange={(v) => setRow(i, { customerProject: v })}
                      />
                    </fieldset>
                  </td>
                  <td className="py-1 pr-2">
                    <fieldset disabled={locked} className="contents">
                      <Combobox
                        ariaLabel={`Service, row ${i + 1}`}
                        options={services}
                        value={r.itemId}
                        onChange={(v) => setRow(i, { itemId: v })}
                      />
                    </fieldset>
                  </td>
                  <td className="py-1 pr-2">
                    <div className="flex items-center gap-1.5">
                      <Checkbox
                        aria-label={`Billable, row ${i + 1}`}
                        checked={r.billable}
                        disabled={locked}
                        onCheckedChange={(c) => setRow(i, { billable: c === true })}
                      />
                      {r.billable ? (
                        <Input
                          aria-label={`Rate, row ${i + 1}`}
                          className="num h-8 text-right"
                          inputMode="decimal"
                          placeholder="Default"
                          disabled={locked}
                          value={r.rate}
                          onChange={(e) => setRow(i, { rate: e.target.value })}
                        />
                      ) : null}
                    </div>
                  </td>
                  <td className="py-1 pr-2">
                    <Input
                      aria-label={`Description, row ${i + 1}`}
                      value={r.description}
                      maxLength={1000}
                      onChange={(e) => setRow(i, { description: e.target.value })}
                    />
                  </td>
                  {r.cells.map((c, d) => (
                    <td key={d} className="py-1 pl-1">
                      <Input
                        aria-label={`${DAY[fromIso(weekDates[d]!).getDay()]} ${weekDates[d]}, row ${i + 1}`}
                        className="num h-8 px-1.5 text-right"
                        aria-invalid={cellMinutes(c.text) === null || undefined}
                        title={c.locked ? 'Billed: this time is on an invoice' : undefined}
                        disabled={c.locked}
                        value={c.text}
                        onChange={(e) => setCell(i, d, e.target.value)}
                        onBlur={() => {
                          const m = cellMinutes(c.text);
                          if (m) setCell(i, d, formatDuration(m));
                        }}
                      />
                    </td>
                  ))}
                  <td className="num py-2 text-right font-medium" data-testid={`ts-row-total-${i}`}>
                    {formatDuration(rowMinutes(r))}
                  </td>
                  <td className="py-1 text-right">
                    {i < rows.length - 1 ? (
                      <button
                        type="button"
                        aria-label={`Delete row ${i + 1}`}
                        className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                        onClick={() => removeRow(i)}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td colSpan={5} className="py-2 text-right">
                Total
              </td>
              {days.map((m, d) => (
                <td key={d} className="num py-2 text-right" data-testid={`ts-day-total-${d}`}>
                  {formatDuration(m)}
                </td>
              ))}
              <td className="num py-2 text-right" data-testid="ts-week-total">
                {formatDuration(weekTotal(rows))}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
        <p className="mt-2 text-xs text-muted">Type hours as 7:30, 7.5 or 7h 30m. Billed time is locked.</p>
        <div className="mt-3 max-w-xl">
          <FormAlert>{error}</FormAlert>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={onClose}>
          Cancel
        </Button>
        <div className="mx-auto" />
        {canSave ? (
          <Button variant="footer-primary" disabled={busy} onClick={() => void save()}>
            Save
          </Button>
        ) : null}
      </div>
    </>
  );
}
