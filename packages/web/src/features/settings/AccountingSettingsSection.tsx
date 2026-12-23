import { useState } from 'react';
import { useSettingsAccess } from '@/lib/permissions';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { ClosingDateMode, ClosingDateSettings, FiscalYearSettings } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { MONTHS } from '@/lib/fiscal-year';
import { useSettingsDirty } from './SettingsChrome';

const SAMPLE_NOTE = ' Sample data: nothing was sent to the server.';

/** One settings row: label on the left, value or editor on the right, pencil to edit (spec 7, Advanced). */
function Row({
  id,
  title,
  editing,
  onEdit,
  read,
  children,
}: {
  id: string;
  title: string;
  editing: boolean;
  onEdit?: () => void;
  read: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="grid grid-cols-[220px_1fr_auto] gap-4 border-t border-border py-4"
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {title}
      </h3>
      <div>{editing ? children : read}</div>
      {!editing && onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${title}`}
          className="self-start rounded-sm p-1 text-muted hover:bg-surface-hover hover:text-fg"
        >
          <Pencil className="size-4" />
        </button>
      ) : (
        <span />
      )}
    </section>
  );
}

function FiscalYearRow({ fy, closingDate }: { fy: FiscalYearSettings; closingDate: string | null }) {
  const { accounting } = useSettingsAccess();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [editing, setEditing] = useState(false);
  const [month, setMonth] = useState(fy.startMonth);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useSettingsDirty(editing && month !== fy.startMonth);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await ds().saveFiscalYearStartMonth(month);
      await queryClient.invalidateQueries({ queryKey: ['settings', 'fiscal-year'] });
      setEditing(false);
      toast(`Fiscal year now starts in ${MONTHS[month - 1]}.${sample ? SAMPLE_NOTE : ''}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Row
      id="fiscal-year"
      title="First month of fiscal year"
      editing={editing}
      onEdit={
        fy.editable && accounting
          ? () => {
              setMonth(fy.startMonth);
              setEditing(true);
            }
          : undefined
      }
      read={
        <div className="text-sm">
          <p>{MONTHS[fy.startMonth - 1]}</p>
          <p className="mt-1 text-muted">
            This fiscal year: {formatDate(fy.thisFiscalYear.from)} – {formatDate(fy.thisFiscalYear.to)}
          </p>
        </div>
      }
    >
      <div className="max-w-sm space-y-3">
        <Label htmlFor="fiscal-start">First month of fiscal year</Label>
        <Select id="fiscal-start" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
          {MONTHS.map((m, i) => (
            <option key={m} value={i + 1}>
              {m}
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted">
          Fiscal-year report periods start in this month. On the Balance Sheet, profit from earlier fiscal
          years is shown in Retained Earnings and this year&apos;s profit as Net Income. Changing it re-cuts
          the reports; no transactions change.
        </p>
        {closingDate && month !== fy.startMonth ? (
          <div role="alert" className="rounded-md border border-warning/40 bg-warning-soft p-3 text-xs">
            Your books are closed through {formatDate(closingDate)}. A new first month also moves the line
            between Retained Earnings and Net Income on Balance Sheets for those closed periods, so reports
            you already filed or shared will no longer match. Total equity stays the same.
          </div>
        ) : null}
        {error ? <FormAlert>{error}</FormAlert> : null}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={busy}>
            Save
          </Button>
        </div>
      </div>
    </Row>
  );
}

function closingSummary(c: ClosingDateSettings): string {
  if (!c.closingDate) return 'Off';
  return `Closed through ${formatDate(c.closingDate)} · ${
    c.mode === 'password' ? 'password needed for changes' : 'warning shown before changes'
  }`;
}

function CloseBooksRow({ closing }: { closing: ClosingDateSettings }) {
  const { closingDate: canClose } = useSettingsAccess();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [editing, setEditing] = useState(false);
  const [on, setOn] = useState(Boolean(closing.closingDate));
  const [date, setDate] = useState(closing.closingDate ?? '');
  const [mode, setMode] = useState<ClosingDateMode>(closing.mode);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useSettingsDirty(
    editing &&
      (on !== Boolean(closing.closingDate) ||
        (on &&
          (date !== (closing.closingDate ?? '') ||
            mode !== closing.mode ||
            password !== '' ||
            confirm !== ''))),
  );

  const start = () => {
    setOn(Boolean(closing.closingDate));
    setDate(closing.closingDate ?? '');
    setMode(closing.mode);
    setPassword('');
    setConfirm('');
    setError(null);
    setEditing(true);
  };

  const validate = (): string | null => {
    if (!on) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Enter a closing date.';
    if (mode === 'password') {
      const needsNew = !closing.hasPassword || password !== '';
      if (needsNew && password.length < 6) return 'The password needs at least 6 characters.';
      if (needsNew && password !== confirm) return 'The passwords don’t match.';
    }
    return null;
  };

  const save = async () => {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (on) {
        await ds().saveClosingDate({
          closingDate: date,
          mode,
          ...(mode === 'password' && password ? { password } : {}),
        });
      } else {
        await ds().clearClosingDate();
      }
      await queryClient.invalidateQueries({ queryKey: ['settings', 'closing-date'] });
      setEditing(false);
      toast(
        `${on ? `Books closed through ${formatDate(date)}.` : 'Books reopened.'}${sample ? SAMPLE_NOTE : ''}`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Row
      id="close-books"
      title="Close the books"
      editing={editing}
      onEdit={canClose ? start : undefined}
      read={<p className="text-sm">{closingSummary(closing)}</p>}
    >
      <div className="max-w-md space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          Close the books
        </label>
        {on ? (
          <>
            <div>
              <Label htmlFor="closing-date">Closing date</Label>
              <Input id="closing-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <fieldset className="space-y-1.5 text-sm">
              <legend className="mb-1 text-[13px] font-medium text-muted">
                When someone edits a transaction dated on or before the closing date
              </legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="closing-mode"
                  checked={mode === 'warn'}
                  onChange={() => setMode('warn')}
                />
                Warn them first, then let them continue
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="closing-mode"
                  checked={mode === 'password'}
                  onChange={() => setMode('password')}
                />
                Warn them and ask for the closing-date password
              </label>
            </fieldset>
            {mode === 'password' ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="closing-password">
                    {closing.hasPassword ? 'New password (leave blank to keep)' : 'Password'}
                  </Label>
                  <Input
                    id="closing-password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="closing-confirm">Confirm password</Label>
                  <Input
                    id="closing-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                  />
                </div>
              </div>
            ) : null}
          </>
        ) : null}
        <p className="text-xs text-muted">
          Closing the books protects finished periods, for example after you file a tax return. Only admins
          can change transactions dated on or before the closing date, and each change is recorded in the
          audit log.
        </p>
        {error ? <FormAlert>{error}</FormAlert> : null}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={busy}>
            Save
          </Button>
        </div>
      </div>
    </Row>
  );
}

/** The fiscal year and Close the books rows, without a heading (embedded in Settings › Advanced). */
export function FiscalYearAndCloseRows() {
  const fy = useQuery(q.fiscalYear());
  const closing = useQuery(q.closingDate());
  return (
    <>
      {fy.isPending ? (
        <Loading label="Loading fiscal year…" />
      ) : fy.isError ? (
        <LoadError error={fy.error} onRetry={() => fy.refetch()} />
      ) : (
        <FiscalYearRow fy={fy.data} closingDate={closing.data?.closingDate ?? null} />
      )}
      {closing.isPending ? (
        <Loading label="Loading closing date…" />
      ) : closing.isError ? (
        <LoadError error={closing.error} onRetry={() => closing.refetch()} />
      ) : (
        <CloseBooksRow closing={closing.data} />
      )}
    </>
  );
}

/** Account and settings › Advanced › Accounting: fiscal year and Close the books. */
export function AccountingSettingsSection() {
  return (
    <div>
      <h2 className="mb-1 text-lg font-semibold">Accounting</h2>
      <FiscalYearAndCloseRows />
    </div>
  );
}

/** Standalone page (the same rows also appear in Settings › Advanced). */
export function AccountingSettingsPage() {
  return (
    <div className="mx-auto max-w-4xl px-6 py-6">
      <h1 className="mb-4 text-2xl font-semibold">Account and settings</h1>
      <div className="rounded-md border border-border bg-surface p-5">
        <AccountingSettingsSection />
      </div>
    </div>
  );
}
