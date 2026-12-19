import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { buildJobStatus, buildOrganization, currentOrganization } from '@/data/engine/onboarding';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { resetAccountGate } from '@/lib/auth/account-gate';
import { getSession } from '@/lib/auth/session';
import { AuthCard, ErrorBanner, Spinner } from './auth-layout';
import { clearPendingCompanyName, readPendingCompanyName } from './pending-company';
import { BuildProgress } from './BuildProgress';
import { CompanyDetailsForm } from './CompanyDetailsForm';
import {
  pollBuild,
  readSetupJob,
  SETUP_TIMING,
  setupJobOwner,
  type BuildStep,
  type SetupValues,
  setupDefaults,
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

/** `/setup`: signed in, company not built yet. One short form, then the building state, then Home. */
export function SetupCompanyPage() {
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [step, setStep] = useState<BuildStep>(0);
  const [companyName, setCompanyName] = useState('');
  // Try again shows the form with what was entered.
  const [lastValues, setLastValues] = useState<SetupValues | undefined>(undefined);
  // The business name asked for on the sign-up page.
  const [initialValues] = useState<SetupValues>(() => ({
    ...setupDefaults(),
    name: readPendingCompanyName(),
  }));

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

  const onSubmit = async (values: SetupValues) => {
    setCompanyName(values.name.trim());
    setLastValues(values);
    try {
      const jobId = await buildOrganization({ ...values, industry: values.industry || undefined });
      clearPendingCompanyName();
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
      throw e;
    }
  };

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
        <BuildProgress step={step} ready={ready} readyText="Taking you to your company…" />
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

  return (
    <AuthCard
      title="Set up your company"
      intro="Last step: this creates your company, with you as its first admin user. You can change most of this later in Settings."
      wide
    >
      <CompanyDetailsForm
        onSubmit={onSubmit}
        submitLabel="Set up company"
        defaultValues={lastValues ?? initialValues}
      />
    </AuthCard>
  );
}
