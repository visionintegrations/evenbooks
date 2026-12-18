/**
 * Pure rules for the "Get in" pages (design/m8-p1-get-in.md): form schemas, the company-setup defaults (country →
 * home currency) and the build poller. No React here; the pages and their tests share these.
 */
import { z } from 'zod';
import type { BuildJobStatus, OrganizationStatus } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { SETUP_JOB_KEY, type Session } from '@/lib/auth/session';
import { COMMON_TIMEZONES, MONTHS } from '@/features/settings/settings-model';

// --- Schemas ---------------------------------------------------------------------------------------------

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const email = z.string().trim().min(1, 'Enter your email').email('Enter a valid email');
const newPassword = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters`);
const name = (what: string) => z.string().trim().min(1, `Enter your ${what}`).max(255, 'That is too long');

export const signupSchema = z.object({
  /** Carried to the company setup step; the sign-up request itself has no company. */
  businessName: z.string().trim().max(255, 'That is too long').optional(),
  firstName: name('first name'),
  lastName: name('last name'),
  email,
  password: newPassword,
});
export type SignupValues = z.infer<typeof signupSchema>;

export const forgotSchema = z.object({ email });
export type ForgotValues = z.infer<typeof forgotSchema>;

export const resetSchema = z
  .object({ password: newPassword, confirm: z.string().min(1, 'Enter the password again') })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'The passwords don’t match' });
export type ResetValues = z.infer<typeof resetSchema>;

export const acceptInviteSchema = z.object({
  firstName: name('first name'),
  lastName: name('last name'),
  password: newPassword,
});
export type AcceptInviteValues = z.infer<typeof acceptInviteSchema>;

// --- Company setup ---------------------------------------------------------------------------------------

/** Countries offered on the setup page, with the currency we default to. Alphabetical by name. */
export const COUNTRIES: { code: string; name: string; currency: string }[] = [
  { code: 'AU', name: 'Australia', currency: 'AUD' },
  { code: 'AT', name: 'Austria', currency: 'EUR' },
  { code: 'BE', name: 'Belgium', currency: 'EUR' },
  { code: 'BR', name: 'Brazil', currency: 'BRL' },
  { code: 'CA', name: 'Canada', currency: 'CAD' },
  { code: 'DK', name: 'Denmark', currency: 'DKK' },
  { code: 'EG', name: 'Egypt', currency: 'EGP' },
  { code: 'FI', name: 'Finland', currency: 'EUR' },
  { code: 'FR', name: 'France', currency: 'EUR' },
  { code: 'DE', name: 'Germany', currency: 'EUR' },
  { code: 'HK', name: 'Hong Kong', currency: 'HKD' },
  { code: 'IN', name: 'India', currency: 'INR' },
  { code: 'IE', name: 'Ireland', currency: 'EUR' },
  { code: 'IT', name: 'Italy', currency: 'EUR' },
  { code: 'JP', name: 'Japan', currency: 'JPY' },
  { code: 'KE', name: 'Kenya', currency: 'KES' },
  { code: 'MY', name: 'Malaysia', currency: 'MYR' },
  { code: 'MX', name: 'Mexico', currency: 'MXN' },
  { code: 'NL', name: 'Netherlands', currency: 'EUR' },
  { code: 'NZ', name: 'New Zealand', currency: 'NZD' },
  { code: 'NG', name: 'Nigeria', currency: 'NGN' },
  { code: 'NO', name: 'Norway', currency: 'NOK' },
  { code: 'PK', name: 'Pakistan', currency: 'PKR' },
  { code: 'PH', name: 'Philippines', currency: 'PHP' },
  { code: 'PT', name: 'Portugal', currency: 'EUR' },
  { code: 'SA', name: 'Saudi Arabia', currency: 'SAR' },
  { code: 'SG', name: 'Singapore', currency: 'SGD' },
  { code: 'ZA', name: 'South Africa', currency: 'ZAR' },
  { code: 'ES', name: 'Spain', currency: 'EUR' },
  { code: 'SE', name: 'Sweden', currency: 'SEK' },
  { code: 'CH', name: 'Switzerland', currency: 'CHF' },
  { code: 'AE', name: 'United Arab Emirates', currency: 'AED' },
  { code: 'GB', name: 'United Kingdom', currency: 'GBP' },
  { code: 'US', name: 'United States', currency: 'USD' },
];

/** Home currency choices: every country default, sorted, unique. */
export const CURRENCIES: string[] = [...new Set(COUNTRIES.map((c) => c.currency))].sort();

/** Suggestions for the optional Industry field (free text is fine). */
export const INDUSTRIES = [
  'Accounting and bookkeeping',
  'Agriculture',
  'Arts and crafts',
  'Construction and trades',
  'Consulting',
  'Education and training',
  'Food and drink',
  'Health and wellness',
  'Hospitality',
  'Manufacturing',
  'Nonprofit',
  'Professional services',
  'Real estate',
  'Retail',
  'Software and IT',
  'Transportation',
  'Wholesale',
];

export function defaultCurrency(country: string): string {
  return COUNTRIES.find((c) => c.code === country)?.currency ?? 'USD';
}

/** The browser's time zone, or the first common zone when it can't be read. */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || COMMON_TIMEZONES[0]!;
  } catch {
    return COMMON_TIMEZONES[0]!;
  }
}

/** Every zone the browser knows (falls back to the common list), with `current` first when missing. */
export function timezoneOptions(current: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  let zones: string[] = COMMON_TIMEZONES;
  try {
    zones = intl.supportedValuesOf?.('timeZone') ?? COMMON_TIMEZONES;
  } catch {
    zones = COMMON_TIMEZONES;
  }
  return current && !zones.includes(current) ? [current, ...zones] : zones;
}

/** The country to suggest from the browser locale (e.g. en-GB → GB), else United States. */
export function browserCountry(locale = globalThis.navigator?.language ?? ''): string {
  const region = locale.split('-')[1]?.toUpperCase();
  return region && COUNTRIES.some((c) => c.code === region) ? region : 'US';
}

export const setupSchema = z.object({
  name: z.string().trim().min(1, 'Enter your business name').max(255, 'That is too long'),
  industry: z.string().trim().max(255, 'That is too long'),
  country: z.string().length(2, 'Choose a country'),
  baseCurrency: z.string().length(3, 'Choose a home currency'),
  fiscalYearStart: z.enum(MONTHS),
  timezone: z.string().min(1, 'Choose a time zone'),
});
export type SetupValues = z.infer<typeof setupSchema>;

export function setupDefaults(): SetupValues {
  const country = browserCountry();
  return {
    name: '',
    industry: '',
    country,
    baseCurrency: defaultCurrency(country),
    fiscalYearStart: 'january',
    timezone: browserTimezone(),
  };
}

// --- Build polling ---------------------------------------------------------------------------------------

/**
 * The job id is only on the organization once the worker starts, so the page keeps it across reloads,
 * tied to the signed-in user and company (see `readSetupJob`). Sign-out clears it.
 */
export { SETUP_JOB_KEY };

/** Who a stored setup job belongs to: the user (id, or email when the session has no id) and the company. */
export function setupJobOwner(
  session: Pick<Session, 'userId' | 'email' | 'organizationId'> | null,
): string | null {
  if (!session) return null;
  return `${session.userId ?? session.email}|${session.organizationId}`;
}

/** The stored build job id, only when it was stored for `owner`. Anything else is dropped. */
export function readSetupJob(owner: string | null): string | null {
  try {
    const raw = sessionStorage.getItem(SETUP_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { owner?: unknown; jobId?: unknown };
    if (owner && parsed.owner === owner && typeof parsed.jobId === 'string' && parsed.jobId)
      return parsed.jobId;
    sessionStorage.removeItem(SETUP_JOB_KEY);
    return null;
  } catch {
    try {
      sessionStorage.removeItem(SETUP_JOB_KEY);
    } catch {
      /* ignore */
    }
    return null;
  }
}

/** Stores (or, with `null`, clears) the build job id for `owner`. */
export function writeSetupJob(owner: string | null, jobId: string | null): void {
  try {
    if (owner && jobId) sessionStorage.setItem(SETUP_JOB_KEY, JSON.stringify({ owner, jobId }));
    else sessionStorage.removeItem(SETUP_JOB_KEY);
  } catch {
    /* ignore */
  }
}

export const POLL_INTERVAL_MS = 1500;
export const POLL_TIMEOUT_MS = 5 * 60_000;

/** Page timings (poll interval, pause on "ready"); tests shorten them. */
export const SETUP_TIMING = { pollMs: POLL_INTERVAL_MS, readyMs: 2000 };

/** The three steps the building state shows: 0 creating, 1 chart of accounts, 2 almost done. */
export type BuildStep = 0 | 1 | 2;

export const BUILD_STEPS = [
  'Creating your books',
  'Adding a starter chart of accounts',
  'Almost done',
] as const;

export function stepFor(job: BuildJobStatus | null): BuildStep {
  if (!job || job.state === 'waiting') return 0;
  if (job.state === 'running') return 1;
  return 2;
}

export type PollResult = 'ready' | 'failed' | 'timeout';

export interface PollDeps {
  jobStatus: (jobId: string) => Promise<BuildJobStatus>;
  currentOrganization: () => Promise<OrganizationStatus>;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  now?: () => number;
  onStep?: (step: BuildStep) => void;
  /** Stop early (the page unmounted). */
  cancelled?: () => boolean;
}

const transient = (e: unknown) =>
  !(e instanceof ApiError) || e.status >= 500 || e.status === 429 || e.status === 408;
const jobGone = (e: unknown) => e instanceof ApiError && e.status === 404;

/**
 * Polls the build until the company is ready. With a job id it reads the job; on 404 (job gone or not this
 * user's) or without an id it reads `organization/current` instead. 5xx and network errors are retried (the
 * shared stack restarts). A completed job is confirmed with `is_ready` before it counts.
 */
export async function pollBuild(jobId: string | null, deps: PollDeps): Promise<PollResult | 'cancelled'> {
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const deadline = now() + POLL_TIMEOUT_MS;
  let id = jobId;
  // Read the organization's job id only until a job finished or answered 404 (it may still be listed there).
  let adopt = true;
  let step: BuildStep = 0;
  const setStep = (s: BuildStep) => {
    if (s !== step) {
      step = s;
      deps.onStep?.(s);
    }
  };
  while (now() < deadline) {
    if (deps.cancelled?.()) return 'cancelled';
    try {
      if (id) {
        const job = await deps.jobStatus(id);
        setStep(stepFor(job));
        if (job.state === 'failed') return 'failed';
        if (job.state === 'completed') {
          // The job may finish a moment before the tenant row says ready; keep checking the organization.
          id = null;
          adopt = false;
          continue;
        }
      } else {
        const org = await deps.currentOrganization();
        if (org.isReady) {
          setStep(2);
          return 'ready';
        }
        if (org.buildJobId && adopt) id = org.buildJobId;
      }
    } catch (e) {
      if (jobGone(e)) {
        id = null;
        adopt = false;
      } else if (!transient(e)) throw e;
    }
    if (deps.cancelled?.()) return 'cancelled';
    await sleep(deps.intervalMs ?? POLL_INTERVAL_MS);
  }
  return 'timeout';
}
