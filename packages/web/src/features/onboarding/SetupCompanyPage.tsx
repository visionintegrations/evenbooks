import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { buildJobStatus, buildOrganization, currentOrganization } from '@/data/engine/onboarding';
import { monthLabel, MONTHS } from '@/features/settings/settings-model';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { resetAccountGate } from '@/lib/auth/account-gate';
import { getSession } from '@/lib/auth/session';
import { cn } from '@/lib/cn';
import { AuthCard, describedBy, ErrorBanner, FormField, Spinner } from './auth-layout';
import {
  BUILD_STEPS,
  COUNTRIES,
  CURRENCIES,
  defaultCurrency,
  INDUSTRIES,
  pollBuild,
  readSetupJob,
  SETUP_TIMING,
  setupJobOwner,
  setupDefaults,
  setupSchema,
  timezoneOptions,
  type BuildStep,
  type SetupValues,
  writeSetupJob,
} from './setup-logic';

type Phase =
  | { kind: 'loading' }
  | { kind: 'form' }
  | { kind: 'building'; jobId: string | null }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string };

// The stored job id belongs to the signed-in user and company; another user's id is never resumed.
const storedJob = () => readSetupJob(setupJobOwner(getSession()));
const storeJob = (id: string | null) => writeSetupJob(setupJobOwner(getSession()), id);

const FIELDS = ['name', 'industry', 'country', 'baseCurrency', 'fiscalYearStart', 'timezone'] as const;

/** `/setup`: signed in, company not built yet. One short form, then the building state, then Home. */
export function SetupCompanyPage() {
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [step, setStep] = useState<BuildStep>(0);
  const [serverError, setServerError] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState('');
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<SetupValues>({ resolver: zodResolver(setupSchema), defaultValues: setupDefaults() });
  const timezone = watch('timezone');

  // First visit or a reload: decide between the form and a build already under way.
  useEffect(() => {
    let live = true;
    const stored = storedJob();
    currentOrganization()
      .then((org) => {
        if (!live) return;
        if (org.isReady) {
          storeJob(null);
          resetAccountGate();
          void navigate({ to: '/dashboard' });
        } else if (stored || org.isBuildRunning) {
          setCompanyName(org.name);
          setPhase({ kind: 'building', jobId: stored ?? org.buildJobId });
        } else setPhase({ kind: 'form' });
      })
      .catch(() => {
        if (!live) return;
        setPhase(stored ? { kind: 'building', jobId: stored } : { kind: 'form' });
      });
    return () => {
      live = false;
    };
  }, [navigate]);

  // While building: poll until ready, failed or out of time.
  const buildingJob = phase.kind === 'building' ? phase.jobId : undefined;
  const isBuilding = phase.kind === 'building';
  useEffect(() => {
    if (!isBuilding) return;
    let cancelled = false;
    setStep(0);
    pollBuild(buildingJob ?? null, {
      jobStatus: buildJobStatus,
      currentOrganization,
      onStep: setStep,
      intervalMs: SETUP_TIMING.pollMs,
      cancelled: () => cancelled,
    })
      .then((result) => {
        if (cancelled || result === 'cancelled') return;
        storeJob(null);
        if (result === 'ready') {
          resetAccountGate();
          setPhase({ kind: 'ready' });
        } else
          setPhase({
            kind: 'failed',
            message:
              result === 'timeout'
                ? 'Setup is taking longer than it should.'
                : 'Something went wrong while we set up your company.',
          });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        storeJob(null);
        setPhase({ kind: 'failed', message: errorMessage(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [isBuilding, buildingJob]);

  // Ready: show it briefly, then go to Home.
  const readyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (phase.kind !== 'ready') return;
    readyTimer.current = setTimeout(() => void navigate({ to: '/dashboard' }), SETUP_TIMING.readyMs);
    return () => {
      if (readyTimer.current) clearTimeout(readyTimer.current);
    };
  }, [phase.kind, navigate]);

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    setCompanyName(values.name.trim());
    try {
      const jobId = await buildOrganization({ ...values, industry: values.industry || undefined });
      storeJob(jobId || null);
      setPhase({ kind: 'building', jobId: jobId || null });
    } catch (e) {
      if (e instanceof ApiError && e.codes.includes('TENANT_ALREADY_BUILT')) {
        resetAccountGate();
        await navigate({ to: '/dashboard' });
        return;
      }
      if (e instanceof ApiError && e.codes.includes('TENANT_IS_BUILDING')) {
        setPhase({ kind: 'building', jobId: storedJob() });
        return;
      }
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

  if (phase.kind === 'loading') {
    return (
      <AuthCard title="Set up your company">
        <Spinner label="Loading…" />
      </AuthCard>
    );
  }

  if (phase.kind === 'building' || phase.kind === 'ready') {
    const ready = phase.kind === 'ready';
    return (
      <AuthCard title={ready ? 'Your company is ready' : `Setting up ${companyName || 'your company'}`}>
        <ol className="space-y-3" aria-label="Setup progress">
          {BUILD_STEPS.map((label, i) => {
            const done = ready || i < step;
            const current = !ready && i === step;
            return (
              <li
                key={label}
                className={cn('flex items-center gap-3 text-sm', done || current ? 'text-fg' : 'text-subtle')}
                aria-current={current ? 'step' : undefined}
              >
                {done ? (
                  <Check aria-hidden className="size-5 text-positive" />
                ) : current ? (
                  <span
                    aria-hidden
                    className="size-5 animate-spin rounded-full border-2 border-border-strong border-t-primary"
                  />
                ) : (
                  <span aria-hidden className="size-5 rounded-full border-2 border-border" />
                )}
                {label}
              </li>
            );
          })}
        </ol>
        <p role="status" className="mt-5 text-sm text-muted">
          {ready
            ? 'Taking you to your company…'
            : 'This usually takes under a minute. You can keep this page open.'}
        </p>
      </AuthCard>
    );
  }

  if (phase.kind === 'failed') {
    return (
      <AuthCard title="Setup didn’t finish">
        <ErrorBanner>{phase.message}</ErrorBanner>
        <Button
          variant="primary"
          size="lg"
          className="mt-5 w-full"
          onClick={() => setPhase({ kind: 'form' })}
        >
          Try again
        </Button>
      </AuthCard>
    );
  }

  const countryReg = register('country');
  return (
    <AuthCard
      title="Set up your company"
      intro="Tell us a little about your business. You can change most of this later in Settings."
      wide
    >
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <FormField id="setup-name" label="Business name" error={errors.name?.message}>
          <Input
            id="setup-name"
            autoComplete="organization"
            {...describedBy('setup-name', errors.name?.message)}
            {...register('name')}
          />
        </FormField>
        <FormField id="setup-industry" label="Industry (optional)" error={errors.industry?.message}>
          <Input
            id="setup-industry"
            list="setup-industry-list"
            {...describedBy('setup-industry', errors.industry?.message)}
            {...register('industry')}
          />
          <datalist id="setup-industry-list">
            {INDUSTRIES.map((i) => (
              <option key={i} value={i} />
            ))}
          </datalist>
        </FormField>
        <FormField id="setup-country" label="Country" error={errors.country?.message}>
          <Select
            id="setup-country"
            {...describedBy('setup-country', errors.country?.message)}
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
          id="setup-currency"
          label="Home currency"
          error={errors.baseCurrency?.message}
          hint="You can’t change this after you add transactions."
        >
          <Select
            id="setup-currency"
            {...describedBy('setup-currency', errors.baseCurrency?.message, true)}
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
            id="setup-fiscal"
            label="First month of fiscal year"
            error={errors.fiscalYearStart?.message}
          >
            <Select
              id="setup-fiscal"
              {...describedBy('setup-fiscal', errors.fiscalYearStart?.message)}
              {...register('fiscalYearStart')}
            >
              {MONTHS.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="setup-timezone" label="Time zone" error={errors.timezone?.message}>
            <Select
              id="setup-timezone"
              {...describedBy('setup-timezone', errors.timezone?.message)}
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
          {isSubmitting ? 'Starting…' : 'Set up company'}
        </Button>
      </form>
    </AuthCard>
  );
}
