/** Add / edit vehicle drawer: Name, Description, Active. */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { ds } from '@/data/source';
import type { Vehicle, VehicleInput } from '@/data/types';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { vehicleFormErrors } from './mileage-logic';

const toValues = (v?: Vehicle | null): VehicleInput => ({
  name: v?.name ?? '',
  description: v?.description ?? '',
  active: v?.active ?? true,
});

export function VehicleFormSheet({
  open,
  onOpenChange,
  vehicle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vehicle?: Vehicle | null;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState<VehicleInput>(() => toValues(vehicle));
  const [errors, setErrors] = useState<Partial<Record<keyof VehicleInput, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setV(toValues(vehicle));
      setErrors({});
      setServerError(null);
    }
  }, [open, vehicle]);

  const submit = async () => {
    const e = vehicleFormErrors(v);
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setServerError(null);
    try {
      await ds().saveVehicle(vehicle?.id ?? null, v);
      await queryClient.invalidateQueries({ queryKey: ['mileage'] });
      toast(`Vehicle “${v.name.trim()}” saved.`);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title={vehicle ? 'Edit vehicle' : 'Add vehicle'} className="w-[min(440px,96vw)]">
        <form
          aria-label="Vehicle"
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <div>
              <Label htmlFor="vehicle-name">Name *</Label>
              <Input
                id="vehicle-name"
                value={v.name}
                maxLength={100}
                aria-invalid={Boolean(errors.name)}
                onChange={(e) => setV({ ...v, name: e.target.value })}
              />
              {errors.name ? <p className="mt-1 text-xs text-danger">{errors.name}</p> : null}
            </div>
            <div>
              <Label htmlFor="vehicle-description">Description</Label>
              <Textarea
                id="vehicle-description"
                rows={3}
                maxLength={1000}
                value={v.description}
                onChange={(e) => setV({ ...v, description: e.target.value })}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                aria-label="Active"
                checked={v.active}
                onCheckedChange={(c) => setV({ ...v, active: c === true })}
              />
              Active
            </label>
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
