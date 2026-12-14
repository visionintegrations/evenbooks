/** New / edit project drawer: Project name, Customer, Start date, End date, Notes, Cost estimate. */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PROJECT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Project } from '@/data/types';
import { errorMessage } from '@/lib/api/errors';
import { parseMoney } from '@/lib/money';

interface Values {
  name: string;
  customerId: string;
  startDate: string;
  endDate: string;
  description: string;
  costEstimate: string;
}

const toValues = (p?: Project | null, customerId = ''): Values => ({
  name: p?.name ?? '',
  customerId: p?.customerId ?? customerId,
  startDate: p?.startDate ?? '',
  endDate: p?.endDate ?? '',
  description: p?.description ?? '',
  costEstimate:
    p?.costEstimate === null || p?.costEstimate === undefined ? '' : (p.costEstimate / 100).toFixed(2),
});

/** Field problems before calling the engine. */
export function projectFormErrors(v: Values): Partial<Record<keyof Values, string>> {
  const e: Partial<Record<keyof Values, string>> = {};
  if (!v.name.trim()) e.name = 'Enter a project name.';
  if (!v.customerId) e.customerId = 'Choose a customer.';
  if (v.startDate && v.endDate && v.endDate < v.startDate)
    e.endDate = 'The end date is before the start date.';
  const est = v.costEstimate.trim() ? parseMoney(v.costEstimate) : 0;
  if (est === null || est < 0) e.costEstimate = 'Enter an amount, e.g. 1,500.00.';
  return e;
}

export function ProjectFormSheet({
  open,
  onOpenChange,
  project,
  defaultCustomerId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project?: Project | null;
  defaultCustomerId?: string;
  onSaved?: (id: string) => void;
}) {
  const { data: customers = [] } = useQuery(q.customers());
  const queryClient = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState<Values>(() => toValues(project, defaultCustomerId));
  const [errors, setErrors] = useState<Partial<Record<keyof Values, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setV(toValues(project, defaultCustomerId));
      setErrors({});
      setServerError(null);
    }
  }, [open, project, defaultCustomerId]);

  const set = (patch: Partial<Values>) => setV((x) => ({ ...x, ...patch }));

  const submit = async () => {
    const e = projectFormErrors(v);
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setServerError(null);
    try {
      const res = await ds().saveProject(project?.id ?? null, {
        name: v.name,
        customerId: v.customerId,
        startDate: v.startDate || null,
        endDate: v.endDate || null,
        description: v.description,
        costEstimate: v.costEstimate.trim() ? parseMoney(v.costEstimate) : null,
      });
      await Promise.all(PROJECT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`Project “${v.name.trim()}” saved.`);
      onOpenChange(false);
      onSaved?.(res.id);
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const err = (k: keyof Values) =>
    errors[k] ? (
      <p className="mt-1 text-xs text-danger" id={`proj-${k}-error`}>
        {errors[k]}
      </p>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title={project ? 'Edit project' : 'New project'} className="w-[min(480px,96vw)]">
        <form
          aria-label="Project"
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <div>
              <Label htmlFor="proj-name">Project name *</Label>
              <Input
                id="proj-name"
                value={v.name}
                maxLength={255}
                aria-invalid={Boolean(errors.name)}
                onChange={(e) => set({ name: e.target.value })}
              />
              {err('name')}
            </div>
            <div>
              <Label htmlFor="proj-customer">Customer *</Label>
              <Combobox
                id="proj-customer"
                ariaLabel="Customer"
                placeholder="Choose a customer"
                invalid={Boolean(errors.customerId)}
                options={customers
                  .filter((c) => c.active || c.id === v.customerId)
                  .map((c) => ({ value: c.id, label: c.displayName }))}
                value={v.customerId}
                onChange={(id) => set({ customerId: id })}
              />
              {err('customerId')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="proj-start">Start date</Label>
                <Input
                  id="proj-start"
                  type="date"
                  value={v.startDate}
                  onChange={(e) => set({ startDate: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="proj-end">End date</Label>
                <Input
                  id="proj-end"
                  type="date"
                  value={v.endDate}
                  aria-invalid={Boolean(errors.endDate)}
                  onChange={(e) => set({ endDate: e.target.value })}
                />
                {err('endDate')}
              </div>
            </div>
            <div>
              <Label htmlFor="proj-notes">Notes</Label>
              <Textarea
                id="proj-notes"
                rows={3}
                value={v.description}
                onChange={(e) => set({ description: e.target.value })}
              />
            </div>
            <div className="w-48">
              <Label htmlFor="proj-estimate">Cost estimate</Label>
              <Input
                id="proj-estimate"
                className="num text-right"
                inputMode="decimal"
                value={v.costEstimate}
                aria-invalid={Boolean(errors.costEstimate)}
                onChange={(e) => set({ costEstimate: e.target.value })}
              />
              {err('costEstimate')}
            </div>
            <FormAlert>{serverError}</FormAlert>
          </div>
          <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              Save
            </Button>
          </div>
        </form>
      </SheetContent>
    </Dialog>
  );
}
