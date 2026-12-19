/**
 * Single time activity (UX spec 3.18): Name, Date, Customer/Project, Service, Billable + rate, start/end times or
 * Time, Description; the summary shows total time and the billable amount. Billed entries keep their time, rate
 * and customer (the engine locks them); only the description can change.
 */
import { useMemo, useState } from 'react';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Clock, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PROJECT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { TimeActivity, TimeActivityInput } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { parseRate, rateInputText } from '@/lib/rate';
import { useCan } from '@/lib/permissions';
import { DateField } from '@/features/invoices/InvoiceFormPage';
import {
  billableAmountCents,
  decodeCustomerProject,
  defaultBillRate,
  encodeCustomerProject,
  formatDuration,
  formatHoursCenti,
  billableHoursCenti,
  MAX_MINUTES,
  minutesFromClock,
  parseDuration,
  projectAbilities,
} from './time-logic';
import { parseWorker, serviceItems, useTimeLookups, workerOptions, workerValue } from './use-time-lookups';

export interface TimeFormValues {
  worker: string;
  date: string;
  customerProject: string;
  itemId: string;
  billable: boolean;
  rate: string;
  useClock: boolean;
  startTime: string;
  endTime: string;
  breakTime: string;
  time: string;
  description: string;
}

export function blankTimeValues(patch: Partial<TimeFormValues> = {}): TimeFormValues {
  return {
    worker: '',
    date: todayIso(),
    customerProject: '',
    itemId: '',
    billable: false,
    rate: '',
    useClock: false,
    startTime: '',
    endTime: '',
    breakTime: '',
    time: '',
    description: '',
    ...patch,
  };
}

export function valuesFromTime(t: TimeActivity): TimeFormValues {
  const clock = Boolean(t.startTime && t.endTime);
  return blankTimeValues({
    worker: workerValue(t.workerType, t.workerId),
    date: t.date,
    customerProject: encodeCustomerProject(t.customerId, t.projectId),
    itemId: t.itemId ?? '',
    billable: t.billable,
    rate: rateInputText(t.billRate),
    useClock: clock,
    startTime: t.startTime ?? '',
    endTime: t.endTime ?? '',
    breakTime: t.breakMinutes ? formatDuration(t.breakMinutes) : '',
    time: clock ? '' : formatDuration(t.minutes),
    description: t.description,
  });
}

/** Minutes the form describes; null when the time can't be read. */
export function formMinutes(v: TimeFormValues): number | null {
  if (v.useClock) return minutesFromClock(v.startTime, v.endTime, v.breakTime);
  const m = parseDuration(v.time);
  return m === null || m < 1 || m > MAX_MINUTES ? null : m;
}

/** Validates the form and builds the engine input, or returns the first problem. */
export function buildTimeInput(
  v: TimeFormValues,
  projects: { id: string; customerId: string }[],
): { input: TimeActivityInput } | { error: string } {
  const worker = parseWorker(v.worker);
  if (!worker) return { error: 'Choose a name (an employee or a vendor).' };
  if (!v.date) return { error: 'Enter a date.' };
  const minutes = formMinutes(v);
  if (minutes === null)
    return {
      error: v.useClock
        ? 'Enter a start and end time on the same day, with the end after the start and the break.'
        : 'Enter the time as 7:30 or 7.5 (up to 24 hours).',
    };
  // A blank rate is sent as null: the engine then uses the employee's default bill rate, then the service's price.
  const rate = v.rate.trim() ? parseRate(v.rate) : null;
  if (v.billable && v.rate.trim() && rate === null)
    return { error: 'Enter the rate per hour as a number with up to 3 decimals.' };
  if (v.billable && !v.customerProject) return { error: 'Choose a customer or project for billable time.' };
  const { customerId, projectId } = decodeCustomerProject(v.customerProject, projects);
  return {
    input: {
      ...worker,
      date: v.date,
      customerId,
      projectId,
      itemId: v.itemId || null,
      billable: v.billable,
      billRate: v.billable ? rate : null,
      description: v.description,
      ...(v.useClock
        ? {
            startTime: v.startTime.trim().padStart(5, '0'),
            endTime: v.endTime.trim().padStart(5, '0'),
            breakMinutes: v.breakTime.trim() ? parseDuration(v.breakTime) : null,
          }
        : { minutes }),
    },
  };
}

export function TimeActivityNewPage() {
  const search = useSearch({ strict: false }) as { projectId?: string; workerId?: string };
  return <TimeActivityForm key="new" initialProjectId={search.projectId} />;
}

export function TimeActivityEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const t = useQuery(q.timeActivity(id));
  if (t.isError) return <LoadError className="mx-6 mt-10" error={t.error} onRetry={() => void t.refetch()} />;
  if (!t.data) return <Loading label="Loading time activity…" />;
  return <TimeActivityForm key={id} saved={t.data} />;
}

function TimeActivityForm({ saved, initialProjectId }: { saved?: TimeActivity; initialProjectId?: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const can = projectAbilities(useCan());
  const lookups = useTimeLookups();
  const settings = useQuery(q.projectSettings());
  const billed = saved?.status === 'billed';
  const init = () =>
    saved
      ? valuesFromTime(saved)
      : blankTimeValues({
          customerProject: initialProjectId ? `p:${initialProjectId}` : '',
          billable: settings.data?.timeBillableByDefault ?? false,
        });
  const [v, setV] = useState<TimeFormValues>(init);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const minutes = formMinutes(v) ?? 0;
  const rate = parseRate(v.rate);
  // No amount preview for a blank rate: the engine fills the rate in on save.
  const amount = v.billable && rate !== null ? billableAmountCents(minutes, rate) : null;
  const workers = useMemo(
    () => workerOptions(lookups.employees, lookups.vendors, v.worker),
    [lookups.employees, lookups.vendors, v.worker],
  );
  const services = useMemo(
    () => serviceItems(lookups.items, v.itemId).map((i) => ({ value: i.id, label: i.name, sub: i.sku })),
    [lookups.items, v.itemId],
  );

  const set = (patch: Partial<TimeFormValues>) => {
    setV((x) => {
      const next = { ...x, ...patch };
      // Rate follows the worker's default bill rate, then the service's price, until the user types one.
      if ((patch.worker !== undefined || patch.itemId !== undefined || patch.billable) && !x.rate) {
        const w = parseWorker(next.worker);
        const emp =
          w?.workerType === 'employee' ? lookups.employees.find((e) => e.id === w.workerId) : undefined;
        const item = lookups.items.find((i) => i.id === next.itemId);
        const dflt = defaultBillRate(w?.workerType, emp, item);
        if (dflt !== null) next.rate = rateInputText(dflt);
      }
      return next;
    });
    setDirty(true);
  };

  const close = () => {
    if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/time' });
  };

  const save = async (action: 'close' | 'new') => {
    const built = buildTimeInput(v, lookups.projects);
    if ('error' in built) return setError(built.error);
    setBusy(true);
    setError(null);
    try {
      await ds().saveTimeActivity(saved?.id ?? null, built.input);
      await Promise.all(PROJECT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`Time saved (${formatDuration(formMinutes(v) ?? 0)}).`);
      setDirty(false);
      if (action === 'new') {
        if (saved) void navigate({ to: '/time/new' });
        else setV(blankTimeValues({ worker: v.worker, date: v.date, billable: v.billable }));
      } else void navigate({ to: '/time' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!saved || !window.confirm('Delete this time activity?')) return;
    try {
      await ds().deleteTimeActivity(saved.id);
      await Promise.all(PROJECT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast('Time activity deleted.');
      void navigate({ to: '/time' });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const canSave = saved ? can.timeEdit : can.timeCreate;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Time activity"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <Clock className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">Time activity</h1>
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        {billed ? <Badge tone="positive">Billed</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[760px] px-6 py-5">
          {billed ? (
            <p className="mb-4 rounded-md border border-border bg-surface px-4 py-2 text-sm" role="status">
              This time is on an invoice, so only its description can change.
            </p>
          ) : null}
          {lookups.error ? <LoadError error={lookups.error} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <fieldset disabled={billed} className="contents">
              <div>
                <Label htmlFor="time-worker">Name *</Label>
                <Combobox
                  id="time-worker"
                  ariaLabel="Name"
                  placeholder="Choose an employee or vendor"
                  options={workers}
                  value={v.worker}
                  onChange={(worker) => set({ worker })}
                />
              </div>
              <div>
                <Label htmlFor="time-date">Date *</Label>
                <DateField id="time-date" value={v.date} onChange={(date) => set({ date })} />
              </div>
              <div>
                <Label htmlFor="time-customer">Customer/Project</Label>
                <Combobox
                  id="time-customer"
                  ariaLabel="Customer/Project"
                  placeholder="Choose a customer or project"
                  options={lookups.customerProjectOptions(saved?.projectId ?? null)}
                  value={v.customerProject}
                  onChange={(customerProject) => set({ customerProject })}
                />
              </div>
              <div>
                <Label htmlFor="time-service">Service</Label>
                <Combobox
                  id="time-service"
                  ariaLabel="Service"
                  placeholder="Choose a service"
                  options={services}
                  value={v.itemId}
                  onChange={(itemId) => set({ itemId })}
                />
              </div>
              <div className="flex items-end gap-3 sm:col-span-2">
                <label className="flex h-9 items-center gap-2 text-sm">
                  <Checkbox
                    aria-label="Billable"
                    checked={v.billable}
                    onCheckedChange={(c) => set({ billable: c === true })}
                  />
                  Billable (/hr)
                </label>
                {v.billable ? (
                  <div className="w-32">
                    <Label htmlFor="time-rate" className="sr-only">
                      Rate per hour
                    </Label>
                    <Input
                      id="time-rate"
                      className="num text-right"
                      inputMode="decimal"
                      placeholder="Default"
                      value={v.rate}
                      onChange={(e) => set({ rate: e.target.value })}
                    />
                  </div>
                ) : null}
              </div>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <Checkbox
                  aria-label="Enter start and end times"
                  checked={v.useClock}
                  onCheckedChange={(c) => set({ useClock: c === true })}
                />
                Enter start and end times
              </label>
              {v.useClock ? (
                <div className="grid grid-cols-3 gap-3 sm:col-span-2">
                  <div>
                    <Label htmlFor="time-start">Start time</Label>
                    <Input
                      id="time-start"
                      type="time"
                      value={v.startTime}
                      onChange={(e) => set({ startTime: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="time-end">End time</Label>
                    <Input
                      id="time-end"
                      type="time"
                      value={v.endTime}
                      onChange={(e) => set({ endTime: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="time-break">Break</Label>
                    <Input
                      id="time-break"
                      className="num"
                      placeholder="0:30"
                      value={v.breakTime}
                      onChange={(e) => set({ breakTime: e.target.value })}
                    />
                  </div>
                </div>
              ) : (
                <div className="w-40">
                  <Label htmlFor="time-time">Time *</Label>
                  <Input
                    id="time-time"
                    className="num"
                    placeholder="hh:mm"
                    value={v.time}
                    onChange={(e) => set({ time: e.target.value })}
                  />
                </div>
              )}
            </fieldset>
            <div className="sm:col-span-2">
              <Label htmlFor="time-description">Description</Label>
              <Textarea
                id="time-description"
                rows={3}
                maxLength={1000}
                value={v.description}
                onChange={(e) => set({ description: e.target.value })}
              />
            </div>
          </div>
          <dl
            className="mt-6 flex justify-end gap-10 border-t border-border pt-4 text-right"
            aria-label="Summary"
            aria-live="polite"
          >
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Total time</dt>
              <dd className="num text-2xl font-semibold" data-testid="time-total">
                {formatDuration(minutes)}
              </dd>
              <dd className="num text-xs text-muted">
                {formatHoursCenti(billableHoursCenti(minutes))} hours
              </dd>
            </div>
            {v.billable ? (
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Billable amount</dt>
                <dd className="num text-2xl font-semibold" data-testid="time-amount">
                  {amount === null ? '–' : formatMoney(amount, { symbol: true })}
                </dd>
              </div>
            ) : null}
          </dl>
          <div className="mt-4">
            <FormAlert>{error}</FormAlert>
          </div>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        {saved && !billed && can.timeDelete ? (
          <Button variant="footer" onClick={() => void remove()}>
            Delete
          </Button>
        ) : null}
        <div className="mx-auto" />
        {canSave ? (
          <div className="flex">
            <Button
              variant="footer-primary"
              className="rounded-r-none"
              disabled={busy}
              onClick={() => void save('new')}
            >
              Save and new
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="footer-primary"
                  className="rounded-l-none border-l border-white/30 px-2"
                  aria-label="More save options"
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top">
                <DropdownMenuItem onSelect={() => void save('close')}>Save and close</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>
    </form>
  );
}
