import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import type { RecurringScheduleInput } from '@/data/types';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import {
  type EndKind,
  FREQUENCIES,
  firstOccurrence,
  SCHEDULE_TYPES,
  type ScheduleFormValues,
  toScheduleInput,
  validateSchedule,
} from './recurring-schedule';

function FieldError({ id, children }: { id: string; children?: string }) {
  return children ? (
    <p id={id} role="alert" className="mt-1 text-xs text-danger">
      {children}
    </p>
  ) : null;
}

/**
 * The recurring template header (spec 9.3): Template name, Type, then the schedule for that type.
 * The transaction itself comes from the form that opened the dialog, or stays as saved when editing.
 */
export function RecurringScheduleDialog({
  open,
  onOpenChange,
  title,
  txnLabel,
  initial,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** "Bill", "Expense", "Invoice": what the template creates. */
  txnLabel: string;
  initial: ScheduleFormValues;
  onSave: (schedule: RecurringScheduleInput) => Promise<void>;
}) {
  const [v, setV] = useState<ScheduleFormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<ScheduleFormValues>) => setV((cur) => ({ ...cur, ...patch }));

  useEffect(() => {
    if (open) {
      setV(initial);
      setErrors({});
      setServerError(null);
    }
    // Reset each time the dialog opens; `initial` is rebuilt by the caller on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const scheduled = v.scheduleType !== 'unscheduled';
  const preview = (() => {
    if (!scheduled || Object.keys(validateSchedule(v)).length) return null;
    const next = firstOccurrence(toScheduleInput(v), todayIso());
    return next
      ? `First ${txnLabel.toLowerCase()} date: ${formatDate(next)}`
      : 'The end date has already passed.';
  })();

  const submit = async () => {
    const errs = validateSchedule(v);
    setErrors(errs);
    setServerError(null);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      await onSave(toScheduleInput(v));
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const field = (name: keyof ScheduleFormValues) => ({
    id: `rt-${name}`,
    'aria-invalid': errors[name] ? true : undefined,
    'aria-describedby': errors[name] ? `rt-${name}-error` : undefined,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description={`Repeats this ${txnLabel.toLowerCase()} on a schedule.`}>
        <form
          noValidate
          aria-label="Recurring schedule"
          onSubmit={(e) => {
            e.preventDefault();
            // React bubbles portal events to the transaction form behind the dialog: don't save it too.
            e.stopPropagation();
            void submit();
          }}
        >
          <div className="grid grid-cols-[2fr_1fr] gap-3">
            <div>
              <Label htmlFor="rt-name">Template name</Label>
              <Input {...field('name')} value={v.name} onChange={(e) => set({ name: e.target.value })} />
              <FieldError id="rt-name-error">{errors.name}</FieldError>
            </div>
            <div>
              <Label htmlFor="rt-scheduleType">Type</Label>
              <Select
                {...field('scheduleType')}
                value={v.scheduleType}
                onChange={(e) => set({ scheduleType: e.target.value as ScheduleFormValues['scheduleType'] })}
              >
                {SCHEDULE_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {v.scheduleType === 'scheduled' ? (
            <div className="mt-3 flex items-center gap-2 text-sm">
              <Label htmlFor="rt-daysInAdvance" className="mb-0">
                Create
              </Label>
              <Input
                {...field('daysInAdvance')}
                className="w-16"
                inputMode="numeric"
                value={v.daysInAdvance}
                onChange={(e) => set({ daysInAdvance: e.target.value })}
              />
              <span>days in advance</span>
            </div>
          ) : null}
          {v.scheduleType === 'reminder' ? (
            <div className="mt-3 flex items-center gap-2 text-sm">
              <Label htmlFor="rt-remindDaysBefore" className="mb-0">
                Remind me
              </Label>
              <Input
                {...field('remindDaysBefore')}
                className="w-16"
                inputMode="numeric"
                value={v.remindDaysBefore}
                onChange={(e) => set({ remindDaysBefore: e.target.value })}
              />
              <span>days before the transaction date</span>
            </div>
          ) : null}
          <FieldError id="rt-daysInAdvance-error">{errors.daysInAdvance}</FieldError>
          <FieldError id="rt-remindDaysBefore-error">{errors.remindDaysBefore}</FieldError>

          {scheduled ? (
            <fieldset className="mt-4 rounded-md border border-border p-3">
              <legend className="px-1 text-[13px] font-medium text-muted">Interval</legend>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <Label htmlFor="rt-frequency">Repeats</Label>
                  <Select
                    {...field('frequency')}
                    className="w-32"
                    value={v.frequency}
                    onChange={(e) => set({ frequency: e.target.value as ScheduleFormValues['frequency'] })}
                  >
                    {FREQUENCIES.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="rt-repeatInterval">Every</Label>
                  <div className="flex items-center gap-2 text-sm">
                    <Input
                      {...field('repeatInterval')}
                      className="w-16"
                      inputMode="numeric"
                      value={v.repeatInterval}
                      onChange={(e) => set({ repeatInterval: e.target.value })}
                    />
                    <span>{FREQUENCIES.find((f) => f.value === v.frequency)?.unit}(s)</span>
                  </div>
                </div>
                <div>
                  <Label htmlFor="rt-startDate">Start date</Label>
                  <Input
                    {...field('startDate')}
                    type="date"
                    className="w-40"
                    value={v.startDate}
                    onChange={(e) => set({ startDate: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="rt-endKind">End</Label>
                  <Select
                    id="rt-endKind"
                    className="w-32"
                    value={v.endKind}
                    onChange={(e) => set({ endKind: e.target.value as EndKind })}
                  >
                    <option value="none">None</option>
                    <option value="date">By</option>
                    <option value="count">After</option>
                  </Select>
                </div>
                {v.endKind === 'date' ? (
                  <div>
                    <Label htmlFor="rt-endDate">End date</Label>
                    <Input
                      {...field('endDate')}
                      type="date"
                      className="w-40"
                      value={v.endDate}
                      onChange={(e) => set({ endDate: e.target.value })}
                    />
                  </div>
                ) : null}
                {v.endKind === 'count' ? (
                  <div>
                    <Label htmlFor="rt-maxOccurrences">Occurrences</Label>
                    <Input
                      {...field('maxOccurrences')}
                      className="w-20"
                      inputMode="numeric"
                      value={v.maxOccurrences}
                      onChange={(e) => set({ maxOccurrences: e.target.value })}
                    />
                  </div>
                ) : null}
              </div>
              <FieldError id="rt-repeatInterval-error">{errors.repeatInterval}</FieldError>
              <FieldError id="rt-startDate-error">{errors.startDate}</FieldError>
              <FieldError id="rt-endDate-error">{errors.endDate}</FieldError>
              <FieldError id="rt-maxOccurrences-error">{errors.maxOccurrences}</FieldError>
              {preview ? <p className="mt-2 text-sm text-muted">{preview}</p> : null}
            </fieldset>
          ) : (
            <p className="mt-4 text-sm text-muted">
              Unscheduled templates never post on their own. Open Recurring transactions and select Use when
              you need one.
            </p>
          )}

          {serverError ? (
            <p role="alert" className="mt-3 rounded-sm border border-danger/40 bg-danger/5 px-3 py-2 text-sm">
              {serverError}
            </p>
          ) : null}
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save template'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
