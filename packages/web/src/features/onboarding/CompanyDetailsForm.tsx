/**
 * The company details form shared by first-time setup (`/setup`) and Add a company (`/companies/new`): the same
 * fields, defaults and validation, so both pages send the same build body (`toBuildBody`).
 */
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { monthLabel, MONTHS } from '@/features/settings/settings-model';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { describedBy, ErrorBanner, FormField } from './auth-layout';
import {
  COUNTRIES,
  CURRENCIES,
  defaultCurrency,
  INDUSTRIES,
  setupDefaults,
  setupSchema,
  timezoneOptions,
  type SetupValues,
} from './setup-logic';

const FIELDS = ['name', 'industry', 'country', 'baseCurrency', 'fiscalYearStart', 'timezone'] as const;

export function CompanyDetailsForm({
  onSubmit,
  submitLabel,
  submittingLabel = 'Starting…',
  idPrefix = 'setup',
  defaultValues,
}: {
  /** Throw to show the error: field errors go under their field, anything else in the banner. */
  onSubmit: (values: SetupValues) => Promise<void>;
  submitLabel: string;
  submittingLabel?: string;
  idPrefix?: string;
  defaultValues?: SetupValues;
}) {
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<SetupValues>({
    resolver: zodResolver(setupSchema),
    defaultValues: defaultValues ?? setupDefaults(),
  });
  const timezone = watch('timezone');
  const id = (name: string) => `${idPrefix}-${name}`;

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await onSubmit(values);
    } catch (e) {
      let onField = false;
      if (e instanceof ApiError) {
        // Fields the engine names differently (location, fiscalYear) stay in the banner text.
        for (const f of FIELDS) {
          const message = e.fieldErrors[f];
          if (message) {
            setError(f, { message });
            onField = true;
          }
        }
      }
      if (!onField) setServerError(errorMessage(e));
    }
  });

  const countryReg = register('country');
  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <FormField id={id('name')} label="Business name" error={errors.name?.message}>
        <Input
          id={id('name')}
          autoComplete="organization"
          {...describedBy(id('name'), errors.name?.message)}
          {...register('name')}
        />
      </FormField>
      <FormField id={id('industry')} label="Industry (optional)" error={errors.industry?.message}>
        <Input
          id={id('industry')}
          list={id('industry-list')}
          {...describedBy(id('industry'), errors.industry?.message)}
          {...register('industry')}
        />
        <datalist id={id('industry-list')}>
          {INDUSTRIES.map((i) => (
            <option key={i} value={i} />
          ))}
        </datalist>
      </FormField>
      <FormField id={id('country')} label="Country" error={errors.country?.message}>
        <Select
          id={id('country')}
          {...describedBy(id('country'), errors.country?.message)}
          {...countryReg}
          onChange={(e) => {
            void countryReg.onChange(e);
            setValue('baseCurrency', defaultCurrency(e.target.value));
          }}
        >
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField
        id={id('currency')}
        label="Home currency"
        error={errors.baseCurrency?.message}
        hint="You can’t change this after you add transactions."
      >
        <Select
          id={id('currency')}
          {...describedBy(id('currency'), errors.baseCurrency?.message, true)}
          {...register('baseCurrency')}
        >
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField
          id={id('fiscal')}
          label="First month of fiscal year"
          error={errors.fiscalYearStart?.message}
        >
          <Select
            id={id('fiscal')}
            {...describedBy(id('fiscal'), errors.fiscalYearStart?.message)}
            {...register('fiscalYearStart')}
          >
            {MONTHS.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id={id('timezone')} label="Time zone" error={errors.timezone?.message}>
          <Select
            id={id('timezone')}
            {...describedBy(id('timezone'), errors.timezone?.message)}
            {...register('timezone')}
          >
            {timezoneOptions(timezone).map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, ' ')}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      {serverError ? <ErrorBanner>{serverError}</ErrorBanner> : null}
      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? submittingLabel : submitLabel}
      </Button>
    </form>
  );
}
