import { useMemo, useState } from 'react';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, History, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { JOURNAL_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { DimensionOption, JournalDetail, JournalInput } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { accountTree, accountTypeLabel } from '@/lib/accounts';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import { DateField, DimensionSelect, FieldError } from '@/features/expenses/purchase-form';
import { MakeRecurringButton } from '@/features/recurring/MakeRecurring';
import {
  blankRows,
  deleteRow,
  firstOfNextMonth,
  formatRowAmount,
  journalProblems,
  journalTotals,
  reverseLines,
  rowsFromLines,
  setRowAccount,
  setRowAmount,
  setRowField,
  sharedClass,
  toJournalLines,
  type JournalRow,
} from './journal-lines';

interface Values {
  date: string;
  journalNo: string;
  memo: string;
  locationId: string;
  headerClassId: string;
  rows: JournalRow[];
}

const blank = (journalNo: string): Values => ({
  date: todayIso(),
  journalNo,
  memo: '',
  locationId: '',
  headerClassId: '',
  rows: blankRows(),
});

const fromDetail = (d: JournalDetail): Values => ({
  date: d.date,
  journalNo: d.journalNo,
  memo: d.memo,
  locationId: d.locationId ?? '',
  headerClassId: sharedClass(d.lines),
  rows: rowsFromLines(d.lines),
});

/** Reverse (spec 3.17): swapped lines, dated the first of the next month. */
const reversalOf = (d: JournalDetail, journalNo: string): Values => ({
  ...fromDetail({ ...d, lines: reverseLines(d.lines) }),
  date: firstOfNextMonth(d.date),
  journalNo,
  memo: `Reverse of journal entry #${d.journalNo}`,
});

/** New journal entry: `/journal-entries/new`, or a reversal with `?reverseOf=<id>`. */
export function JournalEntryPage() {
  const { reverseOf } = useSearch({ strict: false }) as { reverseOf?: string };
  const next = useQuery(q.nextJournalNumber());
  const original = useQuery({ ...q.journal(reverseOf ?? ''), enabled: Boolean(reverseOf) });
  // A failed suggestion just leaves Journal no. blank for the user to fill.
  const nextNo = next.isError ? '' : next.data;
  if (reverseOf && original.isError)
    return <LoadError className="mt-10" error={original.error} onRetry={() => void original.refetch()} />;
  if (nextNo === undefined || (reverseOf && !original.data)) return <Loading label="Loading…" />;
  const initial = reverseOf && original.data ? reversalOf(original.data, nextNo) : blank(nextNo);
  return <JournalForm key={`new-${reverseOf ?? ''}`} journalId={null} initial={initial} />;
}

/** Edit a saved journal entry: `/journal-entries/$id`. */
export function JournalEntryEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const journal = useQuery(q.journal(id));
  if (journal.isError)
    return <LoadError className="mt-10" error={journal.error} onRetry={() => void journal.refetch()} />;
  if (!journal.data) return <Loading label="Loading journal entry…" />;
  return (
    <JournalForm key={id} journalId={id} draft={!journal.data.published} initial={fromDetail(journal.data)} />
  );
}

const th = 'h-9 px-2 text-left text-xs font-semibold uppercase tracking-wide text-muted';

function RecentEntries() {
  const journals = useQuery(q.journals());
  const navigate = useNavigate();
  const recent = (journals.data ?? []).slice(0, 10);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="rounded-full p-2 text-muted hover:bg-surface-hover"
        aria-label="Recent journal entries"
        title="Recent journal entries"
      >
        <History className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        <DropdownMenuLabel>Recent journal entries</DropdownMenuLabel>
        {recent.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted">No journal entries yet</p>
        ) : (
          recent.map((j) => (
            <DropdownMenuItem
              key={j.id}
              onSelect={() => void navigate({ to: '/journal-entries/$id', params: { id: j.id } })}
            >
              <span className="flex w-full items-center justify-between gap-3">
                <span>
                  <span className="num">{formatDate(j.date)}</span> · #{j.journalNo}
                </span>
                <span className="num">{formatMoney(j.total, { symbol: true })}</span>
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ClassCell({
  options,
  value,
  label,
  onChange,
}: {
  options: DimensionOption[];
  value: string;
  label: string;
  onChange: (v: string) => void;
}) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </Select>
  );
}

function JournalForm({
  journalId,
  initial,
  draft = false,
}: {
  journalId: string | null;
  initial: Values;
  /** A saved entry that hasn't posted. Saving posts it, so say so and don't offer Reverse. */
  draft?: boolean;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const accounts = useQuery(q.accounts());
  const dims = useQuery(q.dimensions());
  const customers = useQuery(q.customers());
  const vendors = useQuery(q.vendors());
  const [v, setV] = useState<Values>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Values>) => setV((cur) => ({ ...cur, ...patch }));
  const setRows = (fn: (rows: JournalRow[]) => JournalRow[]) =>
    setV((cur) => ({ ...cur, rows: fn(cur.rows) }));

  const usedAccounts = useMemo(() => new Set(v.rows.map((r) => r.accountId)), [v.rows]);
  const accountOptions = useMemo<ComboOption[]>(
    () =>
      accountTree(
        (accounts.data ?? []).filter((a) => a.active || usedAccounts.has(a.id)),
        accounts.data ?? [],
      ).map((a) => ({ value: a.id, label: a.fullName, sub: accountTypeLabel(a.accountType) })),
    [accounts.data, usedAccounts],
  );
  const usedContacts = useMemo(() => new Set(v.rows.map((r) => r.contactId)), [v.rows]);
  const nameOptions = useMemo<ComboOption[]>(
    () => [
      ...(customers.data ?? [])
        .filter((c) => c.active || usedContacts.has(c.id))
        .map((c) => ({ value: c.id, label: c.displayName, sub: 'Customer' })),
      ...(vendors.data ?? [])
        .filter((x) => x.active || usedContacts.has(x.id))
        .map((x) => ({ value: x.id, label: x.displayName, sub: 'Vendor' })),
    ],
    [customers.data, vendors.data, usedContacts],
  );
  const customerIds = useMemo(() => new Set((customers.data ?? []).map((c) => c.id)), [customers.data]);
  const vendorIds = useMemo(() => new Set((vendors.data ?? []).map((x) => x.id)), [vendors.data]);
  const typeOf = useMemo(
    () => new Map((accounts.data ?? []).map((a) => [a.id, a.accountType])),
    [accounts.data],
  );

  const totals = journalTotals(v.rows);
  const title = `Journal Entry${v.journalNo.trim() ? ` #${v.journalNo.trim()}` : ''}`;

  const close = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/dashboard' });
  };

  /**
   * The entry as the engine takes it, or null when the form has errors (shown on the form). A template (Make
   * recurring) gets its number from the engine, so it doesn't need a journal no.
   */
  const checkedInput = (forTemplate = false): JournalInput | null => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!v.date) errs.date = 'Enter the journal date';
    if (!forTemplate && !v.journalNo.trim()) errs.journalNo = 'Enter a journal no.';
    const problems = journalProblems(v.rows, {
      accountType: (id) => typeOf.get(id),
      isCustomer: (id) => customerIds.has(id),
      isVendor: (id) => vendorIds.has(id),
    });
    if (problems.length) errs.lines = problems.map((p) => p.message).join('. ');
    setErrors(errs);
    if (Object.keys(errs).length) return null;
    const d = dims.data;
    const classesPerLine = Boolean(d?.classes.enabled && !d.classes.perTransaction);
    const headerClass = d?.classes.enabled && d.classes.perTransaction ? v.headerClassId || null : null;
    return {
      date: v.date,
      journalNo: v.journalNo,
      memo: v.memo,
      locationId: d?.locations.enabled ? v.locationId || null : null,
      lines: toJournalLines(v.rows, { classesPerLine, headerClassId: headerClass }),
    };
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    const input = checkedInput();
    if (!input) return;
    setSaving(true);
    try {
      const saved = await ds().saveJournal(journalId, input);
      await Promise.all(JOURNAL_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `Journal entry #${saved.journalNo} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (action === 'close') close();
      else if (journalId) void navigate({ to: '/journal-entries/new' });
      else {
        const nextNo = await queryClient.fetchQuery(q.nextJournalNumber()).catch(() => '');
        setV(blank(nextNo));
        setErrors({});
      }
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);

  const loadError = accounts.error ?? dims.error ?? customers.error ?? vendors.error;
  if (loadError)
    return (
      <LoadError
        className="mt-10"
        error={loadError}
        onRetry={() => {
          void accounts.refetch();
          void dims.refetch();
          void customers.refetch();
          void vendors.refetch();
        }}
      />
    );
  if (!accounts.data || !dims.data || !customers.data || !vendors.data) return <Loading label="Loading…" />;
  const d = dims.data;
  const classColumn = d.classes.enabled && !d.classes.perTransaction ? d.classes.options : null;
  const outOfBalance = totals.diff !== 0;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Journal entry"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-5">
        <RecentEntries />
        <BookOpen className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">{title}</h1>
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
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1280px] px-6 py-5">
          {draft ? (
            <p
              role="status"
              className="mb-4 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm"
            >
              This entry is a draft and isn’t in your books yet. Saving posts it.
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
            <div>
              <Label htmlFor="je-date">Journal date</Label>
              <DateField
                id="je-date"
                value={v.date}
                invalid={Boolean(errors.date)}
                onChange={(date) => set({ date })}
              />
              <FieldError>{errors.date}</FieldError>
            </div>
            <div>
              <Label htmlFor="je-no">Journal no.</Label>
              <Input
                id="je-no"
                value={v.journalNo}
                maxLength={255}
                aria-invalid={Boolean(errors.journalNo)}
                onChange={(e) => set({ journalNo: e.target.value })}
              />
              <FieldError>{errors.journalNo}</FieldError>
            </div>
            {d.locations.enabled ? (
              <DimensionSelect
                id="je-location"
                label={d.locations.label}
                options={d.locations.options}
                value={v.locationId}
                onChange={(locationId) => set({ locationId })}
              />
            ) : null}
            {d.classes.enabled && d.classes.perTransaction ? (
              <DimensionSelect
                id="je-class"
                label="Class"
                options={d.classes.options}
                value={v.headerClassId}
                onChange={(headerClassId) => set({ headerClassId })}
              />
            ) : null}
          </div>

          <div className="mt-5 relative overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full min-w-[980px] border-collapse text-sm" aria-label="Journal lines">
              <thead>
                <tr className="border-b border-border bg-surface-2">
                  <th className={`${th} w-10 text-center`}>#</th>
                  <th className={`${th} w-64`}>Account</th>
                  <th className={`${th} w-32 text-right`}>Debits</th>
                  <th className={`${th} w-32 text-right`}>Credits</th>
                  <th className={th}>Description</th>
                  <th className={`${th} w-52`}>Name</th>
                  {classColumn ? <th className={`${th} w-40`}>Class</th> : null}
                  <th className="w-10">
                    <span className="sr-only">Delete</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r, i) => (
                  <tr key={r.key} className="border-b border-border">
                    <td className="num text-center text-muted">{i + 1}</td>
                    <td className="px-2 py-1">
                      <Combobox
                        ariaLabel={`Account, line ${i + 1}`}
                        options={accountOptions}
                        value={r.accountId}
                        onChange={(accountId) => setRows((rows) => setRowAccount(rows, i, accountId))}
                      />
                    </td>
                    {(['debit', 'credit'] as const).map((side) => (
                      <td key={side} className="px-2 py-1">
                        <Input
                          aria-label={`${side === 'debit' ? 'Debits' : 'Credits'}, line ${i + 1}`}
                          inputMode="decimal"
                          className="num text-right"
                          value={r[side]}
                          onChange={(e) => {
                            const text = e.target.value;
                            setRows((rows) => setRowAmount(rows, i, side, text));
                          }}
                          onBlur={() => setRows((rows) => formatRowAmount(rows, i, side))}
                        />
                      </td>
                    ))}
                    <td className="px-2 py-1">
                      <Input
                        aria-label={`Description, line ${i + 1}`}
                        value={r.description}
                        onChange={(e) => {
                          const description = e.target.value;
                          setRows((rows) => setRowField(rows, i, { description }));
                        }}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Combobox
                        ariaLabel={`Name, line ${i + 1}`}
                        options={nameOptions}
                        value={r.contactId}
                        onChange={(contactId) => setRows((rows) => setRowField(rows, i, { contactId }))}
                      />
                    </td>
                    {classColumn ? (
                      <td className="px-2 py-1">
                        <ClassCell
                          options={classColumn}
                          label={`Class, line ${i + 1}`}
                          value={r.classId}
                          onChange={(classId) => setRows((rows) => setRowField(rows, i, { classId }))}
                        />
                      </td>
                    ) : null}
                    <td className="text-center">
                      <button
                        type="button"
                        aria-label={`Delete line ${i + 1}`}
                        className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                        onClick={() => setRows((rows) => deleteRow(rows, i))}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-surface-2 font-semibold">
                  <td />
                  <td className="px-2 py-2 text-right">Total</td>
                  <td className="num px-4 py-2 text-right" data-testid="total-debits">
                    {formatMoney(totals.debit, { symbol: true })}
                  </td>
                  <td className="num px-4 py-2 text-right" data-testid="total-credits">
                    {formatMoney(totals.credit, { symbol: true })}
                  </td>
                  <td colSpan={classColumn ? 4 : 3} className="px-2 py-2 text-sm" aria-live="polite">
                    {outOfBalance ? (
                      <span className="text-danger">
                        Out of balance by {formatMoney(Math.abs(totals.diff), { symbol: true })}
                      </span>
                    ) : null}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="mt-2 flex gap-2">
            <Button onClick={() => set({ rows: [...v.rows, ...blankRows()] })}>Add lines</Button>
            <Button onClick={() => set({ rows: blankRows() })}>Clear all lines</Button>
          </div>
          <FieldError>{errors.lines}</FieldError>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="je-memo">Memo</Label>
              <Textarea
                id="je-memo"
                rows={3}
                maxLength={1000}
                value={v.memo}
                onChange={(e) => set({ memo: e.target.value })}
              />
            </div>
            <div>
              <FormAlert>{serverError}</FormAlert>
            </div>
          </div>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="footer"
          onClick={() => {
            setV(journalId ? initial : blank(v.journalNo));
            setErrors({});
            setServerError(null);
          }}
        >
          {journalId ? 'Revert' : 'Clear'}
        </Button>
        {journalId && !draft ? (
          <Button
            variant="footer"
            onClick={() => void navigate({ to: '/journal-entries/new', search: { reverseOf: journalId } })}
          >
            Reverse
          </Button>
        ) : null}
        {/* G29: save these lines as a template (Unscheduled = a journal template to Use from the list). */}
        <MakeRecurringButton
          txnLabel="Journal entry"
          defaultName={v.memo.trim().slice(0, 100)}
          className=""
          buildSource={() => {
            const input = checkedInput(true);
            return input ? { txnType: 'journal_entry', input } : null;
          }}
        />
        <div className="ml-auto flex gap-2">
          <Button variant="footer" onClick={() => void save('new')} disabled={saving}>
            Save and new
          </Button>
          <Button variant="footer-primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save and close'}
          </Button>
        </div>
      </div>
    </form>
  );
}
