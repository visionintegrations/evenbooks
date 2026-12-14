import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { q } from '@/data/queries';
import type { Budget, BudgetInput, BudgetInterval, BudgetSubdivideBy } from '@/data/types';
import { errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { useCan } from '@/lib/permissions';
import { INTERVAL_LABELS, INTERVAL_OPTIONS, SUBDIVIDE_LABELS, SUBDIVIDE_OPTIONS } from './budget-grid';
import {
  blankBudgetForm,
  budgetFormAbilities,
  copyName,
  currentFiscalYear,
  fiscalYearLabel,
  fiscalYearOptions,
  toBudgetInput,
  validateBudgetForm,
  type BudgetForm,
} from './budget-logic';

/** The company's current fiscal year (calendar year it starts in) and first month. */
export function useFiscalYearChoice(): { currentFy: number; startMonth: number } {
  const fy = useQuery(q.fiscalYear());
  return {
    currentFy: currentFiscalYear(fy.data?.thisFiscalYear.from, todayIso()),
    startMonth: fy.data?.startMonth ?? 1,
  };
}

function FormError({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="rounded-sm border border-danger/40 bg-danger/5 px-3 py-2 text-sm">
      {error}
    </p>
  ) : null;
}

/** Add budget drawer: Name, Fiscal year, Interval, Pre-fill, Subdivide by (QBO field order). */
export function AddBudgetDrawer({
  open,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: BudgetInput) => Promise<void>;
}) {
  const { currentFy, startMonth } = useFiscalYearChoice();
  const dims = useQuery({ ...q.dimensions(), enabled: open });
  const gates = budgetFormAbilities(useCan());
  const [form, setForm] = useState<BudgetForm>(() => blankBudgetForm(currentFy));
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(blankBudgetForm(currentFy));
      setTouched(false);
      setError(null);
    }
  }, [open, currentFy]);

  const errors = validateBudgetForm(form);
  const set = <K extends keyof BudgetForm>(k: K, v: BudgetForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const available = (s: BudgetSubdivideBy) =>
    s === 'class'
      ? dims.data?.classes.enabled !== false
      : s === 'location'
        ? dims.data?.locations.enabled !== false
        : s === 'customer'
          ? gates.byCustomer
          : true;
  const subdivideLabel = (s: BudgetSubdivideBy) =>
    s === 'location' && dims.data?.locations.label ? dims.data.locations.label : SUBDIVIDE_LABELS[s];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(errors).length) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(toBudgetInput(form));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Add budget">
        <form onSubmit={submit} className="flex flex-1 flex-col gap-4 overflow-auto p-5" noValidate>
          <div>
            <Label htmlFor="bg-name">Name</Label>
            <Input
              id="bg-name"
              value={form.name}
              maxLength={255}
              autoFocus
              aria-invalid={touched && Boolean(errors.name)}
              aria-describedby={touched && errors.name ? 'bg-name-error' : undefined}
              onChange={(e) => set('name', e.target.value)}
            />
            {touched && errors.name ? (
              <p id="bg-name-error" className="mt-1 text-xs text-danger">
                {errors.name}
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor="bg-fy">Fiscal year</Label>
            <Select
              id="bg-fy"
              value={form.fiscalYear}
              onChange={(e) => {
                const y = Number(e.target.value);
                setForm((f) => ({ ...f, fiscalYear: y, prefillYear: y - 1 }));
              }}
            >
              {fiscalYearOptions(currentFy).map((y) => (
                <option key={y} value={y}>
                  {fiscalYearLabel(y, startMonth)}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="bg-interval">Interval</Label>
            <Select
              id="bg-interval"
              value={form.interval}
              onChange={(e) => set('interval', e.target.value as BudgetInterval)}
            >
              {INTERVAL_OPTIONS.map((i) => (
                <option key={i} value={i}>
                  {INTERVAL_LABELS[i]}
                </option>
              ))}
            </Select>
          </div>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">Pre-fill data</legend>
            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="bg-prefill"
                  checked={form.prefill === 'none'}
                  onChange={() => set('prefill', 'none')}
                />
                No pre-fill
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="bg-prefill"
                  disabled={!gates.prefill}
                  checked={form.prefill === 'actuals'}
                  onChange={() => set('prefill', 'actuals')}
                />
                Actual amounts from
              </label>
              {form.prefill === 'actuals' ? (
                <Select
                  aria-label="Pre-fill from fiscal year"
                  className="ml-6 w-auto"
                  value={form.prefillYear}
                  onChange={(e) => set('prefillYear', Number(e.target.value))}
                >
                  {[1, 2, 3]
                    .map((d) => form.fiscalYear - d)
                    .map((y) => (
                      <option key={y} value={y}>
                        {fiscalYearLabel(y, startMonth)}
                      </option>
                    ))}
                </Select>
              ) : null}
            </div>
          </fieldset>
          <div>
            <Label htmlFor="bg-subdivide">Subdivide by</Label>
            <Select
              id="bg-subdivide"
              value={form.subdivideBy}
              onChange={(e) => set('subdivideBy', e.target.value as BudgetSubdivideBy)}
            >
              {SUBDIVIDE_OPTIONS.map((s) => (
                <option key={s} value={s} disabled={!available(s)}>
                  {subdivideLabel(s)}
                  {available(s)
                    ? ''
                    : s === 'customer'
                      ? ' (needs permission to view customers)'
                      : ' (turned off in settings)'}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-muted">
              Enter a separate set of amounts for each one. This can’t change after amounts are saved.
            </p>
          </div>
          <FormError error={error} />
          <div className="mt-auto flex justify-end gap-2 pt-2">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="cta" disabled={saving}>
              Next
            </Button>
          </div>
        </form>
      </SheetContent>
    </Dialog>
  );
}

/** Copy a budget under a new name, optionally into another fiscal year. */
export function CopyBudgetDialog({
  budget,
  onOpenChange,
  onSave,
}: {
  budget: Budget | null;
  onOpenChange: (open: boolean) => void;
  onSave: (input: { name: string; fiscalYear: number }) => Promise<void>;
}) {
  const { currentFy, startMonth } = useFiscalYearChoice();
  const [name, setName] = useState('');
  const [fy, setFy] = useState(currentFy);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (budget) {
      setName(copyName(budget.name));
      setFy(budget.fiscalYear);
      setError(null);
    }
  }, [budget]);
  const years = Array.from(
    new Set([...fiscalYearOptions(currentFy), budget?.fiscalYear ?? currentFy]),
  ).sort();
  return (
    <Dialog open={budget !== null} onOpenChange={onOpenChange}>
      <DialogContent title="Copy budget" className="w-[min(460px,92vw)]">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return setError('Give the copy a name.');
            setSaving(true);
            setError(null);
            try {
              await onSave({ name: name.trim(), fiscalYear: fy });
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setSaving(false);
            }
          }}
        >
          <div>
            <Label htmlFor="bc-name">Name</Label>
            <Input id="bc-name" value={name} maxLength={255} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="bc-fy">Fiscal year</Label>
            <Select id="bc-fy" value={fy} onChange={(e) => setFy(Number(e.target.value))}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {fiscalYearLabel(y, startMonth)}
                </option>
              ))}
            </Select>
          </div>
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              Copy
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RenameBudgetDialog({
  open,
  name,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  name: string;
  onOpenChange: (open: boolean) => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) {
      setValue(name);
      setError(null);
    }
  }, [open, name]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Rename budget" className="w-[min(440px,92vw)]">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!value.trim()) return setError('Give the budget a name.');
            setSaving(true);
            setError(null);
            try {
              await onSave(value.trim());
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setSaving(false);
            }
          }}
        >
          <div>
            <Label htmlFor="br-name">Name</Label>
            <Input
              id="br-name"
              value={value}
              maxLength={255}
              autoFocus
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
