/**
 * `/companies/new`, Add a company (design/m8-create-company.md): the first-time setup form, then the build, then
 * the user is switched into the new company and may invite people. `form → building → invite → Home`, plus
 * `failed` (Try again rebuilds the same company; no second company is created).
 */
import { useEffect, useState } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { createCompany, workspaceBuildStatus, workspaceStatusReader } from '@/data/engine/companies';
import { buildOrganization } from '@/data/engine/onboarding';
import { membersQ } from '@/data/members/queries';
import { membersDs } from '@/data/members/source';
import { useIsSampleData } from '@/data/use-sample-data';
import { AuthCard, ErrorBanner } from '@/features/onboarding/auth-layout';
import { BuildProgress } from '@/features/onboarding/BuildProgress';
import { CompanyDetailsForm } from '@/features/onboarding/CompanyDetailsForm';
import { pollBuild, SETUP_TIMING, type BuildStep, type SetupValues } from '@/features/onboarding/setup-logic';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { getSession } from '@/lib/auth/session';
import { switchCompany } from '@/lib/auth/switch-company';
import {
  INVITE_EMAIL_RE,
  newCompanyOwner,
  readNewCompanyJob,
  writeNewCompanyJob,
  type NewCompanyJob,
} from './new-company-logic';

type Phase =
  | { kind: 'form' }
  | { kind: 'building'; job: NewCompanyJob }
  | { kind: 'failed'; job: NewCompanyJob; message: string }
  | { kind: 'invite'; name: string };

const owner = () => newCompanyOwner(getSession());
const storeJob = (job: NewCompanyJob | null) => writeNewCompanyJob(owner(), job);
const companyName = (job: NewCompanyJob) => job.values.name.trim() || 'your new company';
const toInput = (values: SetupValues) => ({ ...values, industry: values.industry || undefined });

export function CreateCompanyPage() {
  const sample = useIsSampleData();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  // A reload during a build resumes it.
  const [phase, setPhase] = useState<Phase>(() => {
    const stored = readNewCompanyJob(owner());
    if (!stored) return { kind: 'form' };
    if (stored.ready) {
      // Remounted by the switch into the new company: carry on with the invite step.
      if (getSession()?.organizationId === stored.organizationId)
        return { kind: 'invite', name: companyName(stored) };
      storeJob(null);
      return { kind: 'form' };
    }
    return stored.failed
      ? { kind: 'failed', job: stored, message: 'Setting it up didn’t finish.' }
      : { kind: 'building', job: stored };
  });
  const [step, setStep] = useState<BuildStep>(0);
  // The invite step is showing: the build entry has done its job (a reload from here opens the form).
  useEffect(() => {
    if (phase.kind === 'invite') storeJob(null);
  }, [phase.kind]);
  const [retryError, setRetryError] = useState<string | null>(null);

  const close = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/dashboard' });
  };

  // While building: poll the new company until ready, failed or out of time; then switch into it.
  const building = phase.kind === 'building' ? phase.job : null;
  useEffect(() => {
    if (!building) return;
    let cancelled = false;
    setStep(0);
    pollBuild(building.jobId, {
      jobStatus: workspaceBuildStatus,
      currentOrganization: workspaceStatusReader(building.organizationId),
      onStep: setStep,
      intervalMs: SETUP_TIMING.pollMs,
      cancelled: () => cancelled,
    })
      .then((result) => {
        if (cancelled || result === 'cancelled') return;
        if (result === 'ready') {
          // Switching company remounts this page (the router's CompanyScope keys every screen on the company), so
          // the stored entry tells the new mount to open on the invite step instead of the empty form.
          storeJob({ ...building, jobId: null, ready: true, readyAt: Date.now() });
          void queryClient.invalidateQueries({ queryKey: ['companies'] });
          switchCompany(building.organizationId);
          setPhase({ kind: 'invite', name: companyName(building) });
          return;
        }
        // Keep the stored entry without the old job, so a reload still offers the retry.
        storeJob({ ...building, jobId: null, failed: true });
        setPhase({
          kind: 'failed',
          job: building,
          message:
            result === 'timeout'
              ? 'Setting it up is taking longer than it should.'
              : 'Something went wrong while we set it up.',
        });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        storeJob({ ...building, jobId: null, failed: true });
        setPhase({ kind: 'failed', job: building, message: errorMessage(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [building, queryClient]);

  if (sample) {
    return (
      <AuthCard title="Add a company" footer={<CloseLink onClick={close} />}>
        <p className="text-sm text-muted">Not available with sample data.</p>
      </AuthCard>
    );
  }

  if (phase.kind === 'building') {
    return (
      <AuthCard title={`Setting up ${companyName(phase.job)}`}>
        <BuildProgress step={step} ready={false} readyText="" />
        <p className="mt-2 text-xs text-subtle">
          You can leave this page: the company shows up in your list once it’s ready.
        </p>
      </AuthCard>
    );
  }

  if (phase.kind === 'failed') {
    const job = phase.job;
    const retry = async () => {
      setRetryError(null);
      try {
        // Rebuilds the same company: the request names it, the open company stays as it is.
        const jobId = await buildOrganization(toInput(job.values), job.organizationId);
        const next: NewCompanyJob = {
          organizationId: job.organizationId,
          values: job.values,
          jobId: jobId || null,
        };
        storeJob(next);
        setPhase({ kind: 'building', job: next });
      } catch (e) {
        if (
          e instanceof ApiError &&
          e.codes.some((c) => c === 'TENANT_IS_BUILDING' || c === 'TENANT_ALREADY_BUILT')
        ) {
          const next: NewCompanyJob = { organizationId: job.organizationId, values: job.values, jobId: null };
          storeJob(next);
          setPhase({ kind: 'building', job: next });
          return;
        }
        setRetryError(errorMessage(e));
      }
    };
    return (
      <AuthCard title={`We couldn’t finish setting up ${companyName(job)}`}>
        <ErrorBanner>{retryError ?? phase.message}</ErrorBanner>
        <div className="mt-5 flex gap-3">
          <Button variant="primary" size="lg" className="flex-1" onClick={() => void retry()}>
            Try again
          </Button>
          <Button
            size="lg"
            onClick={() => {
              storeJob(null);
              close();
            }}
          >
            Back
          </Button>
        </div>
      </AuthCard>
    );
  }

  if (phase.kind === 'invite') {
    return <InviteStep name={phase.name} onDone={() => void navigate({ to: '/dashboard' })} />;
  }

  const onSubmit = async (values: SetupValues) => {
    const created = await createCompany(toInput(values));
    const job: NewCompanyJob = {
      organizationId: created.organizationId,
      jobId: created.jobId || null,
      values,
    };
    storeJob(job);
    setPhase({ kind: 'building', job });
  };

  return (
    <AuthCard
      title="Add a company"
      intro="This creates a separate set of books. You’ll be its owner."
      wide
      footer={<CloseLink onClick={close} />}
    >
      <CompanyDetailsForm
        idPrefix="new-company"
        onSubmit={onSubmit}
        submitLabel="Create company"
        submittingLabel="Creating…"
      />
    </AuthCard>
  );
}

function CloseLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="text-primary hover:underline" onClick={onClick}>
      Cancel and go back
    </button>
  );
}

/**
 * Optional last step: invite people into the new company, one email and role at a time (the Manage users invite).
 * The session already points at the new company, so the invitation belongs to it.
 */
function InviteStep({ name, onDone }: { name: string; onDone: () => void }) {
  const roles = useQuery(membersQ.roles());
  const list = roles.data ?? [];
  const staff = list.find((r) => r.slug === 'staff') ?? list[0];
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string[]>([]);
  const chosenRoleId = roleId ?? staff?.id ?? null;
  const emailError = touched && !INVITE_EMAIL_RE.test(email.trim()) ? 'Enter an email address.' : null;

  const send = async () => {
    setTouched(true);
    if (!INVITE_EMAIL_RE.test(email.trim()) || chosenRoleId == null || sending) return;
    setSending(true);
    setError(null);
    try {
      await membersDs().inviteUser({ email: email.trim(), roleId: chosenRoleId });
      setSent((s) => [...s, email.trim()]);
      setEmail('');
      setTouched(false);
    } catch (e) {
      // The email and role stay as they are, so Send invite tries again.
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <AuthCard
      title={`Invite people to ${name}`}
      intro="They’ll get an email with a link to join. You can do this later from Manage users."
      wide
      footer={
        <button type="button" className="text-primary hover:underline" onClick={onDone}>
          Skip for now
        </button>
      }
    >
      {sent.length ? (
        <ul className="mb-4 space-y-1 text-sm" aria-label="Invitations sent">
          {sent.map((s) => (
            <li key={s} className="flex items-center gap-2">
              <Check aria-hidden className="size-4 text-positive" /> {s}
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <div>
            <Label htmlFor="new-company-invite-email">Email</Label>
            <Input
              id="new-company-invite-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? 'new-company-invite-email-error' : undefined}
            />
            {emailError ? (
              <p id="new-company-invite-email-error" className="mt-1 text-xs text-danger">
                {emailError}
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor="new-company-invite-role">Role</Label>
            <Select
              id="new-company-invite-role"
              value={chosenRoleId ?? ''}
              onChange={(e) => setRoleId(Number(e.target.value))}
              disabled={!list.length}
            >
              {list.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {error ? <ErrorBanner>{error}</ErrorBanner> : null}
        {roles.isError ? <ErrorBanner>{errorMessage(roles.error)}</ErrorBanner> : null}
        <div className="flex gap-3">
          <Button type="submit" size="lg" className="flex-1" disabled={sending || chosenRoleId == null}>
            {sending ? 'Sending…' : 'Send invite'}
          </Button>
          <Button type="button" variant="primary" size="lg" onClick={onDone}>
            Done
          </Button>
        </div>
      </form>
    </AuthCard>
  );
}
