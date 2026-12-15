/**
 * Add / edit trip drawer, fields in list order: Trip date, Vehicle, Purpose type, Miles, Purpose, Customer
 * (business trips), Billable (only once a business trip names a customer), then Start and End place.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { mileageQ, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Trip, TripPurposeType } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import {
  showBillable,
  tripFormErrors,
  tripInput,
  tripValues,
  vehicleChoices,
  type TripErrors,
  type TripValues,
  BILLED_TRIP_NOTICE,
  isTripBilled,
} from './mileage-logic';

export function TripFormSheet({
  open,
  onOpenChange,
  trip,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The trip to edit; null or undefined adds one. */
  trip?: Trip | null;
}) {
  const vehicles = useQuery({ ...mileageQ.vehicles(), enabled: open });
  const customers = useQuery({ ...q.customers(), enabled: open });
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [v, setV] = useState<TripValues>(() => tripValues(trip, todayIso()));
  const [errors, setErrors] = useState<TripErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choices = vehicleChoices(vehicles.data ?? [], trip?.vehicleId ?? '');
  const onlyVehicle = !trip && choices.length === 1 ? choices[0]!.id : '';

  useEffect(() => {
    if (open) {
      setV(tripValues(trip, todayIso(), onlyVehicle));
      setErrors({});
      setServerError(null);
    }
  }, [open, trip, onlyVehicle]);

  const set = (patch: Partial<TripValues>) => setV((x) => ({ ...x, ...patch }));

  const submit = async () => {
    const e = tripFormErrors(v);
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setServerError(null);
    try {
      await ds().saveTrip(trip?.id ?? null, tripInput(v));
      await queryClient.invalidateQueries({ queryKey: ['mileage'] });
      toast(`Trip saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors as TripErrors);
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const err = (k: keyof TripValues) =>
    errors[k] ? (
      <p className="mt-1 text-xs text-danger" id={`trip-${k}-error`}>
        {errors[k]}
      </p>
    ) : null;

  const business = v.purposeType === 'business';
  // M7-3d-c: a billed trip keeps what its invoice line was priced from (the engine answers TRIP_BILLED).
  const locked = isTripBilled(trip);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title={trip ? 'Edit trip' : 'Add trip'} className="w-[min(480px,96vw)]">
        <form
          aria-label="Trip"
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            {locked ? (
              <p
                role="note"
                className="rounded-md border border-border bg-surface-hover px-3 py-2 text-sm text-muted"
              >
                {BILLED_TRIP_NOTICE}
              </p>
            ) : null}
            <div className="w-48">
              <Label htmlFor="trip-date">Trip date *</Label>
              <Input
                id="trip-date"
                type="date"
                value={v.tripDate}
                disabled={locked}
                aria-invalid={Boolean(errors.tripDate)}
                onChange={(e) => set({ tripDate: e.target.value })}
              />
              {err('tripDate')}
            </div>
            <div>
              <Label htmlFor="trip-vehicle">Vehicle *</Label>
              <Select
                id="trip-vehicle"
                value={v.vehicleId}
                disabled={locked}
                aria-invalid={Boolean(errors.vehicleId)}
                onChange={(e) => set({ vehicleId: e.target.value })}
              >
                <option value="">Choose a vehicle</option>
                {choices.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.active ? x.name : `${x.name} (inactive)`}
                  </option>
                ))}
              </Select>
              {err('vehicleId')}
              {vehicles.data && choices.length === 0 ? (
                <p className="mt-1 text-xs text-muted">Add a vehicle on the Vehicles tab first.</p>
              ) : null}
            </div>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Purpose type</legend>
              <div className="flex gap-4 text-sm">
                {(['business', 'personal'] as TripPurposeType[]).map((p) => (
                  <label key={p} className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="trip-purpose-type"
                      value={p}
                      checked={v.purposeType === p}
                      disabled={locked}
                      onChange={() => set({ purposeType: p })}
                    />
                    {p === 'business' ? 'Business' : 'Personal'}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="w-48">
              <Label htmlFor="trip-miles">Miles *</Label>
              <Input
                id="trip-miles"
                className="num text-right"
                inputMode="decimal"
                value={v.miles}
                disabled={locked}
                aria-invalid={Boolean(errors.miles)}
                onChange={(e) => set({ miles: e.target.value })}
              />
              {err('miles')}
            </div>
            <div>
              <Label htmlFor="trip-purpose">Purpose</Label>
              <Input
                id="trip-purpose"
                value={v.purpose}
                maxLength={1000}
                onChange={(e) => set({ purpose: e.target.value })}
              />
            </div>
            {business ? (
              <div>
                <Label htmlFor="trip-customer">Customer</Label>
                {locked ? (
                  <Input id="trip-customer" value={trip?.customerName ?? ''} disabled readOnly />
                ) : (
                  <Combobox
                    id="trip-customer"
                    ariaLabel="Customer"
                    placeholder="None"
                    invalid={Boolean(errors.customerId)}
                    options={[
                      { value: '', label: 'None' },
                      ...(customers.data ?? [])
                        .filter((c) => c.active || c.id === v.customerId)
                        .map((c) => ({ value: c.id, label: c.displayName })),
                    ]}
                    value={v.customerId}
                    onChange={(id) => set({ customerId: id, ...(id ? {} : { billable: false }) })}
                  />
                )}
                {err('customerId')}
              </div>
            ) : null}
            {showBillable(v) ? (
              <div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    aria-label="Billable"
                    checked={v.billable}
                    disabled={locked}
                    onCheckedChange={(c) => set({ billable: c === true })}
                  />
                  Billable
                </label>
                {err('billable')}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="trip-start">Start place</Label>
                <Input
                  id="trip-start"
                  value={v.startPlace}
                  maxLength={255}
                  onChange={(e) => set({ startPlace: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="trip-end">End place</Label>
                <Input
                  id="trip-end"
                  value={v.endPlace}
                  maxLength={255}
                  onChange={(e) => set({ endPlace: e.target.value })}
                />
              </div>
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
