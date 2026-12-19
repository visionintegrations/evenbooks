import { useEffect, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import { TAX_EXEMPT_REASONS, type CustomerDetail } from '@/data/types';
import { ProfileSaveError } from '@/data/engine/customers';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { CurrencyField } from '@/features/currencies/CurrencyField';
import {
  customerSchema,
  customerToForm,
  emptyCustomer,
  formToCustomerInput,
  suggestDisplayName,
  type CustomerFormValues,
} from './customer-schema';
import { AppName } from '@/components/brand/AppName';

/**
 * Customer form (spec 4.1 "Add customer"), as a side sheet over the list or detail page. Sections in QBO order:
 * Name and contact (with sub-customer), Addresses, Notes, Payments (terms), Additional info (type, tax exempt,
 * credit limit, opening balance). A4 fields show only when the engine has customer profiles.
 */
export function CustomerFormSheet({
  open,
  onOpenChange,
  customer,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer?: CustomerDetail | null;
  onSaved?: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const customerId = customer?.id;
  // Opening the sheet retries anything that answered "unavailable" last time: capabilities are cached for 30 s
  // and the customer for the session, so without this "close and reopen" would show the same notice.
  useEffect(() => {
    if (!open) return;
    void queryClient.invalidateQueries({ queryKey: q.capabilities().queryKey });
    if (customerId) void queryClient.invalidateQueries({ queryKey: q.customer(customerId).queryKey });
  }, [open, customerId, queryClient]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <SheetContent
          title={customer ? 'Customer information' : 'New customer'}
          className="w-[min(680px,96vw)]"
        >
          <CustomerForm
            customer={customer ?? null}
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
  children,
  className,
}: {
  id: string;
  label: string;
  error?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      {children}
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

function CustomerForm({
  customer,
  onDone,
}: {
  customer: CustomerDetail | null;
  onDone: (id?: string) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data: caps } = useQuery(q.capabilities());
  const { data: terms = [] } = useQuery(q.paymentTerms());
  const { data: customers = [] } = useQuery(q.customers());
  const { data: currency = 'USD' } = useQuery(q.baseCurrency());
  // Profile (A4) fields show only when they could be read; whatever is shown is exactly what gets saved.
  const profileUnavailable =
    Boolean(caps?.customerProfilesUnavailable) || customer?.profileStatus === 'unavailable';
  // The profile status the form values were loaded from. Profile fields show only once the values hold the
  // saved profile, never the empty defaults from an unavailable read.
  const [loadedStatus, setLoadedStatus] = useState(customer?.profileStatus);
  const profiles =
    Boolean(caps?.customerProfiles) &&
    !profileUnavailable &&
    (!customer || (customer.profileStatus === 'ok' && loadedStatus === 'ok'));
  const [serverError, setServerError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(customer?.id ?? null);
  const cf = useCustomFieldValues('Customer', customer?.id);

  const form = useForm<CustomerFormValues>({
    resolver: zodResolver(customerSchema),
    defaultValues: customer ? customerToForm(customer) : emptyCustomer(currency, todayIso()),
  });
  const { register, control, setValue, getValues, handleSubmit, formState, setError, reset } = form;

  // The sheet refetches the customer on open. If its profile becomes readable, load the saved values without
  // touching anything the user has already typed (keepDirtyValues), then show the profile fields.
  useEffect(() => {
    if (!customer || customer.profileStatus === loadedStatus) return;
    reset(customerToForm(customer), { keepDirtyValues: true });
    setLoadedStatus(customer.profileStatus);
  }, [customer, loadedStatus, reset]);
  const v = useWatch({ control });
  const errors = formState.errors;

  // New customers default to the company currency once it loads.
  useEffect(() => {
    if (!customer && !formState.dirtyFields.currency) setValue('currency', currency);
  }, [currency, customer, formState.dirtyFields.currency, setValue]);

  // Display name follows company / first + last until the user edits it (QBO behaviour).
  const [nameTouched, setNameTouched] = useState(Boolean(customer));
  const syncName = () => {
    if (!nameTouched) setValue('displayName', suggestDisplayName(getValues()));
  };

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    const cfProblem = cf.check();
    if (cfProblem) {
      setServerError(cfProblem);
      return;
    }
    try {
      const { id } = await ds().saveCustomer(savedId, formToCustomerInput(values), {
        saveProfile: profiles,
      });
      await queryClient.invalidateQueries({ queryKey: ['customers'] });
      toast(`Customer “${values.displayName.trim()}” saved.`);
      const cfError = await cf.save(id);
      if (cfError) {
        // The customer saved; stay open on it so the values can be retried.
        setSavedId(id);
        setValue('id', id);
        toast(cfError, 'error');
        return;
      }
      onDone(id);
    } catch (err) {
      if (err instanceof ProfileSaveError) {
        // The customer itself saved; keep editing it so the next save updates rather than duplicates it.
        setSavedId(err.customerId);
        setValue('id', err.customerId);
        await queryClient.invalidateQueries({ queryKey: ['customers'] });
      }
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) {
          if (field in values) setError(field as keyof CustomerFormValues, { message });
        }
      }
      setServerError(
        err instanceof ProfileSaveError
          ? `The customer was saved, but these details were not: ${err.message}`
          : errorMessage(err),
      );
    }
  });

  const parentOptions = customers
    .filter((c) => c.id !== savedId && c.active)
    .map((c) => ({ value: c.id, label: c.displayName, sub: c.company }));

  const address = (kind: 'billing' | 'shipping') => (
    <div className="grid grid-cols-2 gap-3">
      <Field id={`${kind}-line1`} label="Street address 1" className="col-span-2">
        <Input id={`${kind}-line1`} {...register(`${kind}.line1`)} />
      </Field>
      <Field id={`${kind}-line2`} label="Street address 2" className="col-span-2">
        <Input id={`${kind}-line2`} {...register(`${kind}.line2`)} />
      </Field>
      <Field id={`${kind}-city`} label="City">
        <Input id={`${kind}-city`} {...register(`${kind}.city`)} />
      </Field>
      <Field id={`${kind}-state`} label="State">
        <Input id={`${kind}-state`} {...register(`${kind}.state`)} />
      </Field>
      <Field id={`${kind}-postcode`} label="ZIP code">
        <Input id={`${kind}-postcode`} {...register(`${kind}.postcode`)} />
      </Field>
      <Field id={`${kind}-country`} label="Country">
        <Input id={`${kind}-country`} {...register(`${kind}.country`)} />
      </Field>
    </div>
  );

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      aria-label="Customer"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        {profileUnavailable ? (
          <div className="px-5 pt-4">
            <FormAlert>
              Terms, sub-customer, tax exemption and credit limit can’t be loaded right now, so they are
              hidden and won’t be changed by this save. Close and reopen the form to try again.
            </FormAlert>
          </div>
        ) : null}
        <Section title="Name and contact">
          <div className="grid grid-cols-6 gap-3">
            <Field id="cust-salutation" label="Title" className="col-span-1">
              <Input id="cust-salutation" {...register('salutation')} />
            </Field>
            <Field id="cust-first" label="First name" className="col-span-2">
              <Input id="cust-first" {...register('firstName', { onChange: syncName })} />
            </Field>
            <Field id="cust-last" label="Last name" className="col-span-3">
              <Input id="cust-last" {...register('lastName', { onChange: syncName })} />
            </Field>
            <Field id="cust-company" label="Company name" className="col-span-6">
              <Input id="cust-company" {...register('company', { onChange: syncName })} />
            </Field>
            <Field
              id="cust-display"
              label="Customer display name *"
              className="col-span-6"
              error={errors.displayName?.message}
            >
              <Input
                id="cust-display"
                aria-invalid={Boolean(errors.displayName)}
                aria-required
                {...register('displayName', { onChange: () => setNameTouched(true) })}
              />
            </Field>
            <Field id="cust-email" label="Email" className="col-span-3" error={errors.email?.message}>
              <Input
                id="cust-email"
                type="email"
                aria-invalid={Boolean(errors.email)}
                {...register('email')}
              />
            </Field>
            <Field id="cust-phone" label="Phone number" className="col-span-3">
              <Input id="cust-phone" type="tel" {...register('phone')} />
            </Field>
            <Field id="cust-mobile" label="Mobile number" className="col-span-3">
              <Input id="cust-mobile" type="tel" {...register('mobile')} />
            </Field>
            <Field id="cust-website" label="Website" className="col-span-3">
              <Input id="cust-website" {...register('website')} />
            </Field>
          </div>
          {profiles ? (
            <div className="mt-4 space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={Boolean(v.isSubCustomer)}
                  onCheckedChange={(c) => setValue('isSubCustomer', c === true, { shouldDirty: true })}
                />
                Is a sub-customer
              </label>
              {v.isSubCustomer ? (
                <div className="grid grid-cols-2 gap-3 pl-6">
                  <Field id="cust-parent" label="Parent customer" error={errors.parentId?.message}>
                    <Combobox
                      id="cust-parent"
                      ariaLabel="Parent customer"
                      placeholder="Choose a parent"
                      options={parentOptions}
                      value={v.parentId ?? ''}
                      onChange={(id) => setValue('parentId', id, { shouldDirty: true })}
                      invalid={Boolean(errors.parentId)}
                    />
                  </Field>
                  <Field id="cust-billwith" label="Bill">
                    <Select
                      id="cust-billwith"
                      value={v.billWithParent ? 'parent' : 'self'}
                      onChange={(e) =>
                        setValue('billWithParent', e.target.value === 'parent', { shouldDirty: true })
                      }
                    >
                      <option value="parent">Bill parent customer</option>
                      <option value="self">Bill this customer</option>
                    </Select>
                  </Field>
                </div>
              ) : null}
            </div>
          ) : null}
        </Section>

        <Section title="Addresses">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Billing address</p>
          {address('billing')}
          <label className="mt-3 flex items-center gap-2 text-sm">
            <Checkbox
              checked={Boolean(v.sameAsBilling)}
              onCheckedChange={(c) => setValue('sameAsBilling', c === true, { shouldDirty: true })}
            />
            Shipping address same as billing address
          </label>
          {!v.sameAsBilling ? (
            <div className="mt-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                Shipping address
              </p>
              {address('shipping')}
            </div>
          ) : null}
        </Section>

        <Section title="Notes">
          <Field id="cust-note" label="Notes">
            <Textarea id="cust-note" rows={3} {...register('note')} />
          </Field>
        </Section>

        {profiles ? (
          <Section title="Payments">
            <Field id="cust-terms" label="Terms" className="w-60" error={errors.termId?.message}>
              <Select id="cust-terms" {...register('termId')}>
                <option value="">Company default</option>
                {terms
                  .filter((t) => t.active || t.id === v.termId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </Select>
            </Field>
          </Section>
        ) : null}

        <Section title="Additional info">
          <CustomFieldsBlock state={cf} className="mt-0 mb-3" />
          <div className="grid grid-cols-2 gap-3">
            <Field id="cust-type" label="Customer type">
              <Select id="cust-type" {...register('contactType')}>
                <option value="business">Business</option>
                <option value="individual">Individual</option>
              </Select>
            </Field>
            {/* M8-FX: shown only with multi-currency on; fixed once the customer is saved (engine rule). */}
            <CurrencyField
              id="cust-currency"
              value={v.currency ?? ''}
              onChange={(code) => setValue('currency', code, { shouldDirty: true })}
              locked={Boolean(savedId)}
              lockedNote="A customer’s currency is fixed once the customer is saved."
              error={errors.currency?.message}
            />
          </div>
          {profiles ? (
            <div className="mt-4 space-y-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={Boolean(v.taxExempt)}
                  onCheckedChange={(c) => setValue('taxExempt', c === true, { shouldDirty: true })}
                />
                Exempt from sales tax
              </label>
              {v.taxExempt ? (
                <div className="grid grid-cols-2 gap-3 pl-6">
                  <Field
                    id="cust-exempt-reason"
                    label="Reason for exemption"
                    error={errors.taxExemptReason?.message}
                  >
                    <Select
                      id="cust-exempt-reason"
                      aria-invalid={Boolean(errors.taxExemptReason)}
                      {...register('taxExemptReason')}
                    >
                      <option value="">Select a reason</option>
                      {TAX_EXEMPT_REASONS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field id="cust-exempt-details" label="Exemption details">
                    <Input id="cust-exempt-details" {...register('taxExemptionDetails')} />
                  </Field>
                </div>
              ) : null}
              <Field
                id="cust-credit"
                label="Credit limit"
                className="w-60"
                error={errors.creditLimit?.message}
              >
                <Input
                  id="cust-credit"
                  inputMode="decimal"
                  className="num text-right"
                  aria-invalid={Boolean(errors.creditLimit)}
                  aria-describedby="cust-credit-hint"
                  {...register('creditLimit')}
                />
                <p id="cust-credit-hint" className="mt-1 text-xs text-muted">
                  <AppName /> warns when an invoice goes over it; it never blocks the sale.
                </p>
              </Field>
            </div>
          ) : null}
          {!savedId ? (
            <div className="mt-4 grid grid-cols-2 gap-3">
              <Field id="cust-opening" label="Opening balance" error={errors.openingBalance?.message}>
                <Input
                  id="cust-opening"
                  inputMode="decimal"
                  className="num text-right"
                  {...register('openingBalance')}
                />
              </Field>
              <Field id="cust-opening-at" label="as of">
                <Input id="cust-opening-at" type="date" {...register('openingBalanceAt')} />
              </Field>
            </div>
          ) : null}
        </Section>
      </div>

      <div className="space-y-2 border-t border-border px-5 py-3">
        <FormAlert>{serverError}</FormAlert>
        <div className="flex justify-end gap-2">
          <Button onClick={() => onDone(savedId && savedId !== customer?.id ? savedId : undefined)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </form>
  );
}
