/**
 * Add a company (design/m8-create-company.md): the build of the company being added is kept in sessionStorage so a
 * reload of `/companies/new` resumes it. It belongs to the signed-in user (not to the open company: adding one does
 * not change it); another user's entry is dropped. Sign-out clears it.
 */
import type { SetupValues } from '@/features/onboarding/setup-logic';
import { NEW_COMPANY_JOB_KEY, type Session } from '@/lib/auth/session';

/**
 * How long a finished-build entry (`ready`) stays usable. It only has to survive the remount that the switch into
 * the new company causes; an older one is left over (say, the tab was closed mid-switch) and is dropped.
 */
export const READY_ENTRY_MAX_AGE_MS = 5 * 60_000;

/** `failed` and `ready` are mutually exclusive: a build ends one way or the other, and each write sets at most one. */
export interface NewCompanyJob {
  organizationId: string;
  jobId: string | null;
  /** The form values, so a failed build can be retried after a reload. */
  values: SetupValues;
  /** The last build failed: a reload shows Try again instead of polling. */
  failed?: boolean;
  /**
   * The build finished and the session was switched into the company. Switching remounts every screen (the
   * router's CompanyScope), so the remounted page reads this to open on the invite step; it then clears the entry.
   */
  ready?: boolean;
  /** When `ready` was set (epoch ms), for the age check in {@link readNewCompanyJob}. */
  readyAt?: number;
}

const isStaleReady = (job: Partial<NewCompanyJob>) =>
  !!job.ready && (typeof job.readyAt !== 'number' || Date.now() - job.readyAt > READY_ENTRY_MAX_AGE_MS);

/** Who a stored build belongs to: the user id, or the email when the session has no id. */
export function newCompanyOwner(session: Pick<Session, 'userId' | 'email'> | null): string | null {
  if (!session) return null;
  return String(session.userId ?? session.email);
}

export function readNewCompanyJob(owner: string | null): NewCompanyJob | null {
  try {
    const raw = sessionStorage.getItem(NEW_COMPANY_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { owner?: unknown; job?: Partial<NewCompanyJob> };
    const job = parsed.job;
    if (
      owner &&
      parsed.owner === owner &&
      job &&
      typeof job.organizationId === 'string' &&
      job.values &&
      !isStaleReady(job)
    )
      return {
        organizationId: job.organizationId,
        jobId: typeof job.jobId === 'string' && job.jobId ? job.jobId : null,
        values: job.values,
        ...(job.failed ? { failed: true } : {}),
        ...(job.ready ? { ready: true, readyAt: job.readyAt } : {}),
      };
    sessionStorage.removeItem(NEW_COMPANY_JOB_KEY);
    return null;
  } catch {
    try {
      sessionStorage.removeItem(NEW_COMPANY_JOB_KEY);
    } catch {
      /* ignore */
    }
    return null;
  }
}

/** Stores (or, with `null`, clears) the company being added for `owner`. */
export function writeNewCompanyJob(owner: string | null, job: NewCompanyJob | null): void {
  try {
    if (owner && job) sessionStorage.setItem(NEW_COMPANY_JOB_KEY, JSON.stringify({ owner, job }));
    else sessionStorage.removeItem(NEW_COMPANY_JOB_KEY);
  } catch {
    /* ignore */
  }
}

/** The plain email check the invite step runs before any request (same as Manage users). */
export const INVITE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
