import { useMemo, useRef, useState } from 'react';
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { SavedReport } from '@/data/types';
import { reportDef } from '@/features/reports/catalog';
import { parseReportSearch } from '@/features/reports/viewer-search';
import { formatDate, todayIso } from '@/lib/dates';
import { useSession } from '@/lib/auth/session';
import { useCan } from '@/lib/permissions';
import {
  addRecipients,
  DAY_OPTIONS,
  LIMITS,
  PERIOD_OPTIONS,
  REPEAT_OPTIONS,
  WEEKDAYS,
  cadenceText,
  defaultSubject,
  draftFromSchedule,
  draftRecurrence,
  draftToInput,
  editInput,
  emptyDraft,
  optionsFromSearch,
  periodSupported,
  periodText,
  presetOf,
  scheduleAbilities,
  saveErrorOf,
  upcomingDates,
  type DraftErrors,
  type ScheduleDraft,
} from './logic';
import { RS_KEY, rsq, rss } from './queries';
import type { OrgUser, Repeat, ReportSchedule, ScheduleSettings } from './types';

const newRoute = getRouteApi('/app/reports/schedules/new');
const editRoute = getRouteApi('/app/reports/schedules/$id');

/** `/reports/schedules/new`: schedule a custom report, or a standard report saved on the way. */
export function NewSchedulePage() {
  const search = newRoute.useSearch();
  return <ScheduleFormLoader search={search} />;
}

/** `/reports/schedules/$id`: edit a schedule. */
export function EditSchedulePage() {
  const { id } = editRoute.useParams();
  return <ScheduleFormLoader id={Number(id)} search={{}} />;
}

export function ScheduleFormLoader({
  id,
  search,
}: {
  id?: number;
  search: { saved?: string; report?: string; opts?: string };
}) {
  const abilities = scheduleAbilities(useCan());
  const settings = useQuery({ ...rsq.settings(), enabled: abilities.use });
  const users = useQuery(rsq.users());
  const saved = useQuery(q.savedReports());
  const schedule = useQuery({ ...rsq.one(id ?? 0), enabled: id !== undefined });
  const pending = settings.isPending || saved.isPending || (id !== undefined && schedule.isPending);
  const error = settings.error ?? saved.error ?? schedule.error;
  return (
    <div className="mx-auto max-w-3xl px-6 py-5">
      <Link to="/reports/schedules" className="text-sm text-primary hover:underline">
        ← Report email schedules
      </Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">
        {id !== undefined ? 'Edit email schedule' : 'Set email schedule'}
      </h1>
      {!abilities.use ? (
        <p className="mt-4 text-sm text-muted">Your role can’t schedule report emails.</p>
      ) : error ? (
        <LoadError
          className="mt-6"
          error={error}
          onRetry={() => {
            void settings.refetch();
            void saved.refetch();
            if (id !== undefined) void schedule.refetch();
          }}
        />
      ) : pending ? (
        <Loading label="Loading…" />
      ) : (
        <ScheduleForm
          schedule={id !== undefined ? (schedule.data ?? null) : null}
          settings={settings.data!}
          users={users.data ?? []}
          usersUnavailable={users.isError}
          savedReports={saved.data!}
          search={search}
        />
      )}
    </div>
  );
}

function ScheduleForm({
  schedule,
  settings,
  users,
  usersUnavailable,
  savedReports,
  search,
}: {
  schedule: ReportSchedule | null;
  settings: ScheduleSettings;
  users: OrgUser[];
  usersUnavailable: boolean;
  savedReports: SavedReport[];
  search: { saved?: string; report?: string; opts?: string };
}) {
  const today = todayIso();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const userId = session?.mode === 'demo' ? 1 : session?.userId;
  const takesOwnership = !!schedule && userId !== undefined && schedule.runAsUserId !== userId;
  const schedulable = settings.schedulableReportTypes;
  const choices = savedReports.filter((r) => schedulable.includes(r.reportType));

  // A standard report opened from the viewer: it is saved as a custom report when the schedule is saved.
  const fromViewer = !schedule && !search.saved && search.report ? search.report : null;
  const viewerDef = fromViewer ? reportDef(fromViewer) : undefined;
  const viewerOptions = useMemo(() => optionsFromSearch(search.opts), [search.opts]);
  const [newName, setNewName] = useState(viewerDef ? `${viewerDef.name} (emailed)` : '');
  const [newPeriod, setNewPeriod] = useState(() => {
    const p = fromViewer ? presetOf(viewerOptions, fromViewer) : 'last_month';
    return PERIOD_OPTIONS.some((o) => o.value === p) ? p : 'last_month';
  });
  const createdReportId = useRef<string | null>(null);

  const [draft, setDraft] = useState<ScheduleDraft>(() => {
    if (schedule) return draftFromSchedule(schedule);
    const initial = search.saved ? savedReports.find((r) => r.id === search.saved) : undefined;
    return emptyDraft(today, initial?.id ?? '', initial?.name ?? viewerDef?.name ?? '');
  });
  const [errors, setErrors] = useState<DraftErrors>({});
  // Address text typed in To / Cc but not added yet: it is added (or refused) when the form is saved.
  const [pendingTo, setPendingTo] = useState('');
  const [pendingCc, setPendingCc] = useState('');
  const [serverError, setServerError] = useState<string | null>(null);
  const set = (patch: Partial<ScheduleDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const selected = choices.find((r) => r.id === draft.savedReportId);
  const isNew = !schedule;
  const preview = useMemo(() => {
    try {
      return upcomingDates(draftRecurrence(draft), today, 3);
    } catch {
      return [];
    }
  }, [draft, today]);

  const save = useMutation({
    mutationFn: async (draft: ScheduleDraft) => {
      const ctx = { today, users, allowedDomains: settings.allowedDomains, isNew };
      // Check the form first with a placeholder report id when the report is saved on the way.
      const probe = draftToInput(
        fromViewer ? { ...draft, savedReportId: draft.savedReportId || 'pending' } : draft,
        ctx,
      );
      const extra: DraftErrors = {};
      if (fromViewer && !newName.trim()) extra.savedReportId = 'Name the custom report.';
      if ('errors' in probe) {
        setErrors({ ...probe.errors, ...extra });
        return null;
      }
      if (Object.keys(extra).length) {
        setErrors(extra);
        return null;
      }
      setErrors({});
      let savedReportId = draft.savedReportId;
      if (fromViewer) {
        if (!createdReportId.current) {
          const options = { ...parseReportSearch(viewerOptions), period: newPeriod };
          delete (options as Record<string, unknown>).from;
          delete (options as Record<string, unknown>).to;
          const res = await ds().saveReport(null, {
            name: newName.trim(),
            reportType: fromViewer,
            options,
          });
          createdReportId.current = res.id;
          void qc.invalidateQueries({ queryKey: ['reports', 'saved'] });
        }
        savedReportId = createdReportId.current;
      }
      const input = { ...probe.input, savedReportId };
      return schedule ? rss().edit(schedule.id, editInput(input, schedule)) : rss().create(input);
    },
    onSuccess: async (row) => {
      if (!row) return;
      toast(
        row.nextRunDate
          ? `Schedule saved. First email on ${formatDate(row.nextRunDate)}.`
          : 'Schedule saved.',
      );
      await qc.invalidateQueries({ queryKey: RS_KEY });
      void navigate({ to: '/reports/schedules' });
    },
    onError: (err) => {
      const { field, message } = saveErrorOf(err);
      if (field) setErrors((e) => ({ ...e, [field]: message }));
      setServerError(message);
    },
  });

  return (
    <form
      className="mt-4 space-y-6"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setServerError(null);
        // Flush addresses typed but not added; a refused one blocks the save with its inline error.
        let next = draft;
        let blocked = false;
        for (const [field, text, clear] of [
          ['to', pendingTo, setPendingTo],
          ['cc', pendingCc, setPendingCc],
        ] as const) {
          if (!text.trim()) continue;
          const res = addRecipients(text, next[field], users, settings.allowedDomains);
          if (!res.ok) {
            setErrors((er) => ({ ...er, [field]: res.error }));
            blocked = true;
            continue;
          }
          next = { ...next, [field]: res.values };
          clear('');
        }
        if (next !== draft) setDraft(next);
        if (blocked) return;
        save.mutate(next);
      }}
    >
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      {takesOwnership ? (
        <p role="note" className="rounded-lg border border-border bg-surface p-3 text-sm">
          You’re not the owner of this schedule. When you save it, you become its owner and the report runs
          with your permissions.
        </p>
      ) : null}

      <section aria-labelledby="rs-report" className="rounded-lg border border-border bg-surface p-4">
        <h2 id="rs-report" className="font-semibold">
          Report
        </h2>
        {fromViewer ? (
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <p className="text-sm sm:col-span-2">
              {viewerDef?.name ?? fromViewer}, with the customizations you had on screen. Saving the schedule
              also saves it under Custom reports.
            </p>
            {!schedulable.includes(fromViewer) ? (
              <p className="text-sm text-danger sm:col-span-2">
                This report can’t be emailed on a schedule yet.
              </p>
            ) : null}
            <div>
              <Label htmlFor="rs-new-name">Custom report name</Label>
              <Input
                id="rs-new-name"
                value={newName}
                maxLength={120}
                aria-invalid={Boolean(errors.savedReportId)}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rs-period">Report period</Label>
              <Select id="rs-period" value={newPeriod} onChange={(e) => setNewPeriod(e.target.value)}>
                {PERIOD_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
            {errors.savedReportId ? (
              <p className="text-xs text-danger sm:col-span-2">{errors.savedReportId}</p>
            ) : null}
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="rs-saved">Custom report</Label>
              <Select
                id="rs-saved"
                value={draft.savedReportId}
                aria-invalid={Boolean(errors.savedReportId)}
                onChange={(e) => {
                  const r = choices.find((x) => x.id === e.target.value);
                  set({
                    savedReportId: e.target.value,
                    ...(r && (!draft.subject || isNew) ? { subject: defaultSubject(r.name) } : {}),
                  });
                }}
              >
                <option value="">Choose a report</option>
                {schedule && !selected ? (
                  <option value={schedule.savedReportId}>
                    {schedule.reportName ?? (schedule.reportPrivate ? 'Private report' : 'Deleted report')}
                  </option>
                ) : null}
                {choices.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
              {errors.savedReportId ? (
                <p className="mt-1 text-xs text-danger">{errors.savedReportId}</p>
              ) : null}
              {!choices.length ? (
                <p className="mt-1 text-xs text-muted">
                  No custom reports can be emailed yet. Open a report such as Profit and Loss and choose
                  Schedule email there.
                </p>
              ) : null}
            </div>
            <div>
              <p className="text-sm font-medium">Report period</p>
              <p className="mt-2 text-sm">
                {selected ? periodText(selected.options, selected.reportType) : '—'}
              </p>
              {selected && !periodSupported(selected.options, selected.reportType) ? (
                <p className="mt-1 text-xs text-danger">
                  This range can’t move with each email. Edit the custom report to use a range like Last
                  month.
                </p>
              ) : (
                <p className="mt-1 text-xs text-muted">
                  Comes from the custom report. Dates are worked out on each send date.
                </p>
              )}
            </div>
          </div>
        )}
      </section>

      <section aria-labelledby="rs-when" className="rounded-lg border border-border bg-surface p-4">
        <h2 id="rs-when" className="font-semibold">
          When to send
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <Label htmlFor="rs-repeat">Repeat</Label>
            <Select
              id="rs-repeat"
              value={draft.repeat}
              onChange={(e) => set({ repeat: e.target.value as Repeat })}
            >
              {REPEAT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          {draft.repeat !== 'semi_monthly' ? (
            <div>
              <Label htmlFor="rs-every">
                Every ({REPEAT_OPTIONS.find((o) => o.value === draft.repeat)?.unit})
              </Label>
              <Input
                id="rs-every"
                inputMode="numeric"
                value={draft.everyN}
                aria-invalid={Boolean(errors.everyN)}
                onChange={(e) => set({ everyN: e.target.value })}
              />
              {errors.everyN ? <p className="mt-1 text-xs text-danger">{errors.everyN}</p> : null}
            </div>
          ) : null}
          {draft.repeat === 'weekly' ? (
            <div>
              <Label htmlFor="rs-weekday">On</Label>
              <Select
                id="rs-weekday"
                value={draft.weekday}
                onChange={(e) => set({ weekday: Number(e.target.value) })}
              >
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {draft.repeat === 'monthly' || draft.repeat === 'semi_monthly' ? (
            <div>
              <Label htmlFor="rs-day">{draft.repeat === 'monthly' ? 'On day' : 'First day'}</Label>
              <Select
                id="rs-day"
                value={draft.dayOfMonth}
                onChange={(e) => set({ dayOfMonth: Number(e.target.value) })}
              >
                {DAY_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {draft.repeat === 'semi_monthly' ? (
            <div>
              <Label htmlFor="rs-day2">Second day</Label>
              <Select
                id="rs-day2"
                value={draft.secondDay}
                aria-invalid={Boolean(errors.secondDay)}
                onChange={(e) => set({ secondDay: Number(e.target.value) })}
              >
                {DAY_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </Select>
              {errors.secondDay ? <p className="mt-1 text-xs text-danger">{errors.secondDay}</p> : null}
            </div>
          ) : null}
          <div>
            <Label htmlFor="rs-start">Start date</Label>
            <Input
              id="rs-start"
              type="date"
              value={draft.startDate}
              aria-invalid={Boolean(errors.startDate)}
              onChange={(e) => set({ startDate: e.target.value })}
            />
            {errors.startDate ? <p className="mt-1 text-xs text-danger">{errors.startDate}</p> : null}
          </div>
          <div>
            <Label htmlFor="rs-end">Ends</Label>
            <Select
              id="rs-end"
              value={draft.endType}
              onChange={(e) => set({ endType: e.target.value as ScheduleDraft['endType'] })}
            >
              <option value="none">Never</option>
              <option value="on_date">On a date</option>
              <option value="after_n">After a number of emails</option>
            </Select>
          </div>
          {draft.endType === 'on_date' ? (
            <div>
              <Label htmlFor="rs-end-date">End date</Label>
              <Input
                id="rs-end-date"
                type="date"
                value={draft.endDate}
                aria-invalid={Boolean(errors.endDate)}
                onChange={(e) => set({ endDate: e.target.value })}
              />
            </div>
          ) : null}
          {draft.endType === 'after_n' ? (
            <div>
              <Label htmlFor="rs-end-after">Number of emails</Label>
              <Input
                id="rs-end-after"
                inputMode="numeric"
                value={draft.endAfter}
                aria-invalid={Boolean(errors.endAfter)}
                onChange={(e) => set({ endAfter: e.target.value })}
              />
              {errors.endAfter ? <p className="mt-1 text-xs text-danger">{errors.endAfter}</p> : null}
            </div>
          ) : null}
        </div>
        {errors.endDate ? <p className="mt-1 text-xs text-danger">{errors.endDate}</p> : null}
        <p className="mt-3 text-sm" aria-live="polite">
          {cadenceText(draftRecurrence(draft))}.{' '}
          {preview.length
            ? `Next emails: ${preview.map(formatDate).join(', ')}.`
            : 'No emails would be sent.'}
        </p>
        <p className="mt-1 text-xs text-muted">
          Emails go out once on each send date, early in the day in the company’s time zone (Settings →
          Company). A date that was missed while the schedule was paused is not sent later. If a send fails,
          it isn’t tried again: the next email goes out on the next send date.
        </p>
      </section>

      <section aria-labelledby="rs-email" className="rounded-lg border border-border bg-surface p-4">
        <h2 id="rs-email" className="font-semibold">
          Email
        </h2>
        <datalist id="rs-users">
          {users.map((u) => (
            <option key={u.email} value={u.email}>
              {u.name}
            </option>
          ))}
        </datalist>
        <div className="mt-3 space-y-3">
          <RecipientList
            id="rs-to"
            label="To"
            values={draft.to}
            text={pendingTo}
            onTextChange={setPendingTo}
            error={errors.to}
            users={users}
            allowedDomains={settings.allowedDomains}
            onChange={(to) => {
              set({ to });
              setErrors((e) => ({ ...e, to: undefined }));
            }}
            onError={(msg) => setErrors((e) => ({ ...e, to: msg }))}
          />
          <RecipientList
            id="rs-cc"
            label="Cc"
            values={draft.cc}
            text={pendingCc}
            onTextChange={setPendingCc}
            error={errors.cc}
            users={users}
            allowedDomains={settings.allowedDomains}
            onChange={(cc) => {
              set({ cc });
              setErrors((e) => ({ ...e, cc: undefined }));
            }}
            onError={(msg) => setErrors((e) => ({ ...e, cc: msg }))}
          />
          <p className="text-xs text-muted">
            Reports can go to people who use this company
            {settings.allowedDomains.length
              ? `, and to addresses at ${settings.allowedDomains.join(', ')}`
              : ''}
            . {usersUnavailable ? 'The user list couldn’t be loaded, so type each address. ' : ''}
            An admin manages other allowed domains under{' '}
            <Link to="/settings/report-email" className="text-primary hover:underline">
              Recipient domains
            </Link>
            .
          </p>
          <div>
            <Label htmlFor="rs-subject">Subject</Label>
            <Input
              id="rs-subject"
              value={draft.subject}
              maxLength={LIMITS.SUBJECT_LENGTH}
              aria-invalid={Boolean(errors.subject)}
              onChange={(e) => set({ subject: e.target.value })}
            />
            {errors.subject ? <p className="mt-1 text-xs text-danger">{errors.subject}</p> : null}
          </div>
          <div>
            <Label htmlFor="rs-note">Message</Label>
            <Textarea
              id="rs-note"
              rows={3}
              maxLength={LIMITS.NOTE_LENGTH}
              value={draft.note}
              aria-invalid={Boolean(errors.note)}
              onChange={(e) => set({ note: e.target.value })}
            />
            {errors.note ? <p className="mt-1 text-xs text-danger">{errors.note}</p> : null}
          </div>
          <fieldset>
            <legend className="text-sm font-medium">Send the report as</legend>
            <div className="mt-2 flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={draft.attachPdf} onCheckedChange={(v) => set({ attachPdf: v === true })} />
                PDF attachment
              </label>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={draft.attachXlsx}
                  onCheckedChange={(v) => set({ attachXlsx: v === true })}
                />
                Excel (XLSX) attachment
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={draft.bodyTable} onCheckedChange={(v) => set({ bodyTable: v === true })} />
                Table in the email
              </label>
            </div>
            {errors.format ? <p className="mt-1 text-xs text-danger">{errors.format}</p> : null}
          </fieldset>
        </div>
      </section>

      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="ghost" onClick={() => void navigate({ to: '/reports/schedules' })}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Save schedule
        </Button>
      </div>
    </form>
  );
}

/** Address chips plus a box that takes a company user (suggested) or a typed address, checked as it is added. */
function RecipientList({
  id,
  label,
  values,
  text,
  onTextChange: setText,
  error,
  users,
  allowedDomains,
  onChange,
  onError,
}: {
  id: string;
  label: string;
  values: string[];
  text: string;
  onTextChange: (text: string) => void;
  error?: string;
  users: OrgUser[];
  allowedDomains: string[];
  onChange: (v: string[]) => void;
  onError: (msg: string) => void;
}) {
  const add = () => {
    if (!text.trim()) return;
    const res = addRecipients(text, values, users, allowedDomains);
    if (!res.ok) {
      onError(res.error);
      return;
    }
    setText('');
    onChange(res.values);
  };
  const nameOf = (email: string) => users.find((u) => u.email === email)?.name;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {values.length ? (
        <ul className="mb-1.5 flex flex-wrap gap-1.5" aria-label={`${label} recipients`}>
          {values.map((email) => (
            <li
              key={email}
              className="inline-flex items-center gap-1 rounded-full bg-surface-hover px-2 py-0.5 text-xs"
            >
              {nameOf(email) ? `${nameOf(email)} <${email}>` : email}
              <button
                type="button"
                aria-label={`Remove ${email}`}
                className="rounded-full p-0.5 text-muted hover:text-fg"
                onClick={() => onChange(values.filter((v) => v !== email))}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Input
          id={id}
          list="rs-users"
          placeholder="Choose a user or type an address"
          value={text}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="secondary" onClick={add} disabled={!text.trim()}>
          Add
        </Button>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
