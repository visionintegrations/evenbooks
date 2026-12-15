import { useEffect, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { VendorDetail } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import {
  emptyVendor,
  formToVendorInput,
  suggestDisplayName,
  vendorSchema,
  vendorToForm,
  type VendorFormValues,
} from './vendor-schema';
import { CurrencyField } from '@/features/currencies/CurrencyField';
import {
  VendorTaxFields,
  draftFromProfile,
  draftToInput,
  validTaxId,
  type VendorTaxDraft,
} from '@/features/vendor-1099/VendorTaxFields';

const NOT_AVAILABLE = 'Not available yet';

/**
 * Vendor form (spec 4.2) as a side sheet: Name and contact, Address, Notes, Additional info. Fields the engine
 * has no column for (terms, default expense category) are shown disabled with a note. Business ID no. and the
 * 1099 flag are saved through the 1099 module (M7-3a) when the engine has it, and shown disabled otherwise.
 */
export function VendorFormSheet({
  open,
  onOpenChange,
  vendor,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendor?: VendorDetail | null;
  onSaved?: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <SheetContent title={vendor ? 'Vendor information' : 'New vendor'} className="w-[min(680px,96vw)]">
          <VendorForm
            vendor={vendor ?? null}
            onDone={(id) => {
              onOpenChange(false);
              if (id) onSaved?.(id);
            }}
          />
        </SheetContent>
      ) : null}
    </Dialog>
  );
}

function Field({
  id,
  label,
  error,
  note,
  children,
  className,
}: {
  id: string;
  label: string;
  error?: string;
  note?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {note ? <p className="mt-1 text-xs text-muted">{note}</p> : null}
      {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="border-b border-border px-5 py-4">
      <legend className="sr-only">{title}</legend>
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {children}
    </fieldset>
  );
}

function VendorForm({ vendor, onDone }: { vendor: VendorDetail | null; onDone: (id?: string) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const cf = useCustomFieldValues('Vendor', vendor?.id ?? undefined);
  const sample = useIsSampleData();
  const { data: currency = 'USD' } = useQuery(q.baseCurrency());
  const [serverError, setServerError] = useState<string | null>(null);
  const year = Number(todayIso().slice(0, 4));
  const { data: boxes } = useQuery({
    queryKey: ['tax-form-boxes', year],
    queryFn: () => ds().taxFormBoxes(year),
    staleTime: 5 * 60_000,
  });
  const taxAvailable = Boolean(boxes);
  const { data: taxProfile = null, isSuccess: taxLoaded } = useQuery({
    queryKey: ['vendor-tax-profile', vendor?.id ?? 'new'],
    queryFn: () => (vendor ? ds().vendorTaxProfile(vendor.id) : Promise.resolve(null)),
    enabled: taxAvailable,
  });
  const [taxDraft, setTaxDraft] = useState<VendorTaxDraft | null>(null);
  const [taxError, setTaxError] = useState<string | null>(null);
  const draft = taxDraft ?? draftFromProfile(taxProfile);
  // The vendor this form edits. A new vendor whose custom fields fail to save stays open on its new id.
  const [savedId, setSavedId] = useState<string | null>(vendor?.id ?? null);
  const form = useForm<VendorFormValues>({
    resolver: zodResolver(vendorSchema),
    defaultValues: vendor ? vendorToForm(vendor) : emptyVendor(currency, todayIso()),
  });
  const { register, setValue, getValues, handleSubmit, formState, setError } = form;
  const currencyValue = useWatch({ control: form.control, name: 'currency' }) ?? '';
  const errors = formState.errors;

  useEffect(() => {
    if (!vendor && !formState.dirtyFields.currency) setValue('currency', currency);
  }, [currency, vendor, formState.dirtyFields.currency, setValue]);

  const [nameTouched, setNameTouched] = useState(Boolean(vendor));
  const syncName = () => {
    if (!nameTouched) setValue('displayName', suggestDisplayName(getValues()));
  };

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    setTaxError(null);
    if (draft.taxId && !validTaxId(draft.taxId)) {
      setTaxError('Enter 9 digits (dashes are fine).');
      return;
    }
    if (draft.taxId && !draft.taxIdType) {
      setTaxError('Choose the tax ID type (EIN or SSN).');
      return;
    }
    const cfProblem = cf.check();
    if (cfProblem) {
      setServerError(cfProblem);
      return;
    }
    try {
      const { id } = await ds().saveVendor(savedId, formToVendorInput(values));
      const taxInput = taxAvailable ? draftToInput(draft, taxProfile) : null;
      if (taxInput) {
        try {
          await ds().saveVendorTaxProfile(id, taxInput);
          await queryClient.invalidateQueries({ queryKey: ['vendor-tax-profile'] });
        } catch (err) {
          // The vendor saved; stay open on it so a retry updates it rather than creating another.
          setSavedId(id);
          setTaxError(`The vendor was saved, but its 1099 details were not: ${errorMessage(err)}`);
          return;
        }
      }
      await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `Vendor “${values.displayName.trim()}” saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      const cfError = await cf.save(id);
      if (cfError) {
        // The vendor saved; stay open on it so the values can be retried.
        setSavedId(id);
        toast(cfError, 'error');
        return;
      }
      onDone(id);
    } catch (err) {
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) {
          if (field in values) setError(field as keyof VendorFormValues, { message });
        }
      }
      setServerError(errorMessage(err));
    }
  });

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      aria-label="Vendor"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section title="Name and contact">
          <div className="grid grid-cols-6 gap-3">
            <Field id="vend-salutation" label="Title" className="col-span-1">
              <Input id="vend-salutation" {...register('salutation')} />
            </Field>
            <Field id="vend-first" label="First name" className="col-span-2">
              <Input id="vend-first" {...register('firstName', { onChange: syncName })} />
            </Field>
            <Field id="vend-last" label="Last name" className="col-span-3">
              <Input id="vend-last" {...register('lastName', { onChange: syncName })} />
            </Field>
            <Field id="vend-company" label="Company name" className="col-span-6">
              <Input id="vend-company" {...register('company', { onChange: syncName })} />
            </Field>
            <Field
              id="vend-display"
              label="Vendor display name *"
              className="col-span-6"
              error={errors.displayName?.message}
            >
              <Input
                id="vend-display"
                aria-invalid={Boolean(errors.displayName)}
                aria-required
                {...register('displayName', { onChange: () => setNameTouched(true) })}
              />
            </Field>
            <Field id="vend-email" label="Email" className="col-span-3" error={errors.email?.message}>
              <Input
                id="vend-email"
                type="email"
                aria-invalid={Boolean(errors.email)}
                {...register('email')}
              />
            </Field>
            <Field id="vend-phone" label="Phone number" className="col-span-3">
              <Input id="vend-phone" type="tel" {...register('phone')} />
            </Field>
            <Field id="vend-mobile" label="Mobile number" className="col-span-3">
              <Input id="vend-mobile" type="tel" {...register('mobile')} />
            </Field>
            <Field id="vend-website" label="Website" className="col-span-3">
              <Input id="vend-website" {...register('website')} />
            </Field>
          </div>
        </Section>

        <Section title="Address">
          <div className="grid grid-cols-2 gap-3">
            <Field id="vend-line1" label="Street address 1" className="col-span-2">
              <Input id="vend-line1" {...register('billing.line1')} />
            </Field>
            <Field id="vend-line2" label="Street address 2" className="col-span-2">
              <Input id="vend-line2" {...register('billing.line2')} />
            </Field>
            <Field id="vend-city" label="City">
              <Input id="vend-city" {...register('billing.city')} />
            </Field>
            <Field id="vend-state" label="State">
              <Input id="vend-state" {...register('billing.state')} />
            </Field>
            <Field id="vend-postcode" label="ZIP code">
              <Input id="vend-postcode" {...register('billing.postcode')} />
            </Field>
            <Field id="vend-country" label="Country">
              <Input id="vend-country" {...register('billing.country')} />
            </Field>
          </div>
        </Section>

        <Section title="Notes">
          <Field id="vend-note" label="Notes">
            <Textarea id="vend-note" rows={3} {...register('note')} />
          </Field>
        </Section>

        <Section title="Additional info">
          <CustomFieldsBlock state={cf} className="mt-0 mb-3" />
          <div className="grid grid-cols-2 gap-3">
            <Field id="vend-account-no" label="Account no." error={errors.accountNo?.message}>
              <Input id="vend-account-no" {...register('accountNo')} />
            </Field>
            {/* M8-FX: shown only with multi-currency on; fixed once the vendor is saved (engine rule). */}
            <CurrencyField
              id="vend-currency"
              value={currencyValue}
              onChange={(code) => setValue('currency', code, { shouldDirty: true })}
              locked={Boolean(vendor)}
              lockedNote="A vendor’s currency is fixed once the vendor is saved."
              error={errors.currency?.message}
            />
            {taxAvailable && (taxLoaded || !vendor) ? (
              <VendorTaxFields profile={taxProfile} draft={draft} onChange={setTaxDraft} error={taxError} />
            ) : (
              <Field id="vend-business-id" label="Business ID no." note={NOT_AVAILABLE}>
                <Input id="vend-business-id" disabled />
              </Field>
            )}
            <Field id="vend-terms" label="Terms" note={NOT_AVAILABLE}>
              <Select id="vend-terms" disabled>
                <option>—</option>
              </Select>
            </Field>
            <Field id="vend-default-category" label="Default expense category" note={NOT_AVAILABLE}>
              <Select id="vend-default-category" disabled>
                <option>—</option>
              </Select>
            </Field>
            {taxAvailable ? null : (
              <div className="flex flex-col justify-end">
                <label className="flex items-center gap-2 text-sm text-muted">
                  <Checkbox disabled aria-label="Track payments for 1099" />
                  Track payments for 1099
                </label>
                <p className="mt-1 text-xs text-muted">{NOT_AVAILABLE}</p>
              </div>
            )}
          </div>
          {!vendor ? (
            <div className="mt-4 grid grid-cols-2 gap-3">
              <Field id="vend-opening" label="Opening balance" error={errors.openingBalance?.message}>
                <Input
                  id="vend-opening"
                  inputMode="decimal"
                  className="num text-right"
                  aria-invalid={Boolean(errors.openingBalance)}
                  {...register('openingBalance')}
                />
              </Field>
              <Field id="vend-opening-at" label="as of" error={errors.openingBalanceAt?.message}>
                <Input id="vend-opening-at" type="date" {...register('openingBalanceAt')} />
              </Field>
            </div>
          ) : null}
        </Section>
      </div>

      <div className="space-y-2 border-t border-border px-5 py-3">
        <FormAlert>{serverError}</FormAlert>
        <div className="flex justify-end gap-2">
          <Button onClick={() => onDone()}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </form>
  );
}
