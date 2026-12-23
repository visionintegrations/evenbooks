/** Time entries (hub "Time"): every time activity with date, name and billing-status filters. */
import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { TimeActivity, TimeStatus } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { addDays, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { formatDuration, projectAbilities } from './time-logic';
import { PartialListNotice, TimeEntriesTable } from './TimeEntriesTable';
import { parseWorker, useTimeLookups, workerOptions } from './use-time-lookups';

/** Totals of the entries shown. */
export function timeTotals(rows: TimeActivity[]) {
  return {
    minutes: rows.reduce((s, t) => s + t.minutes, 0),
    unbilled: rows.filter((t) => t.status === 'unbilled').reduce((s, t) => s + t.billableAmount, 0),
  };
}

/** Entries for the name and status filters, with their totals. */
export function filterTime(entries: TimeActivity[], worker: string, status: TimeStatus | 'all') {
  const w = parseWorker(worker);
  const rows = entries.filter(
    (t) =>
      (!w || (t.workerType === w.workerType && t.workerId === w.workerId)) &&
      (status === 'all' || t.status === status),
  );
  return { rows, ...timeTotals(rows) };
}

export function TimeEntriesPage() {
  const can = projectAbilities(useCan());
  const sample = useIsSampleData();
  const lookups = useTimeLookups();
  const [from, setFrom] = useState(addDays(todayIso(), -30));
  const [to, setTo] = useState(todayIso());
  const [worker, setWorker] = useState('');
  const [status, setStatus] = useState<TimeStatus | 'all'>('all');
  // The old rows stay while new dates load, so the table (and its column filters) is not thrown away.
  const entries = useQuery({
    ...q.timeActivities({ from: from || undefined, to: to || undefined }),
    placeholderData: keepPreviousData,
  });
  const view = useMemo(
    () => filterTime(entries.data?.rows ?? [], worker, status),
    [entries.data, worker, status],
  );
  const shown = entries.data?.rows.length ?? 0;
  const partial = entries.data ? shown < entries.data.total : false;
  // The totals follow the table's column filters.
  const [matching, setMatching] = useState<string[] | null>(null);
  const totals = useMemo(() => {
    if (!matching) return view;
    const ids = new Set(matching);
    return timeTotals(view.rows.filter((t) => ids.has(t.id)));
  }, [view, matching]);

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Time entries {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {can.timeCreate ? (
          <div className="flex gap-2">
            <Button asChild>
              <Link to="/time/timesheet">Weekly timesheet</Link>
            </Button>
            <Button variant="primary" asChild>
              <Link to="/time/new">Add time</Link>
            </Button>
          </div>
        ) : null}
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="time-from">From</Label>
          <Input id="time-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="time-to">To</Label>
          <Input id="time-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="w-64">
          <Label htmlFor="time-filter-worker">Name</Label>
          <Combobox
            id="time-filter-worker"
            ariaLabel="Name filter"
            placeholder="Everyone"
            options={[
              { value: '', label: 'Everyone' },
              ...workerOptions(lookups.employees, lookups.vendors, worker),
            ]}
            value={worker}
            onChange={setWorker}
          />
        </div>
        <div>
          <Label htmlFor="time-status">Status</Label>
          <Select
            id="time-status"
            className="w-40"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
          >
            <option value="all">All</option>
            <option value="unbilled">Unbilled</option>
            <option value="billed">Billed</option>
            <option value="not_billable">Not billable</option>
          </Select>
        </div>
        {partial ? null : (
          <p className="ml-auto text-sm text-muted" aria-live="polite">
            <span className="num font-medium text-fg">{formatDuration(totals.minutes)}</span> hours ·{' '}
            <span className="num font-medium text-fg">{formatMoney(totals.unbilled, { symbol: true })}</span>{' '}
            unbilled
          </p>
        )}
      </div>
      <div className="mt-3">
        {entries.data ? <PartialListNotice shown={shown} total={entries.data.total} /> : null}
        {entries.isError ? (
          <LoadError error={entries.error} onRetry={() => void entries.refetch()} />
        ) : entries.isPending ? (
          <Loading label="Loading time…" />
        ) : (
          <TimeEntriesTable
            entries={view.rows}
            columnFilters={!partial}
            onFilteredIds={setMatching}
            lookups={lookups}
            showLaborCost={can.viewCosts}
            emptyMessage={
              shown === 0
                ? 'No time in these dates. Choose Add time or Weekly timesheet to record hours.'
                : 'No time matches these filters.'
            }
          />
        )}
      </div>
    </div>
  );
}
