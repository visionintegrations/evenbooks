/**
 * M8 P1 "Get in" engine calls (design/m8-p1-get-in.md): sign-up, email confirmation, password reset, invitations
 * and the company build. They are engine-only (a sample session never needs them), so they live outside
 * `DataSource`. Public calls go through `publicRequest()` (no auth header; a 401 never signs anyone out); signed-in
 * calls go through `request()`. Requests are sent camelCase, responses arrive snake_case and are camelised.
 */
import type {
  AcceptInviteInput,
  AuthMeta,
  BuildJobState,
  BuildJobStatus,
  BuildOrganizationInput,
  InviteAcceptMode,
  InviteCheck,
  OrganizationStatus,
  SignupInput,
  UserAccount,
} from '@/data/types';
import { publicRequest, request } from './http';

const seg = (s: string) => encodeURIComponent(s);

export async function authMeta(): Promise<AuthMeta> {
  const raw = await publicRequest<Partial<AuthMeta>>('GET', '/api/auth/meta');
  return {
    signupDisabled: Boolean(raw?.signupDisabled),
    signupHasExceptions: Boolean(raw?.signupHasExceptions),
    googleEnabled: Boolean(raw?.googleEnabled),
    appName: typeof raw?.appName === 'string' && raw.appName.trim() ? raw.appName : 'Evenbooks',
  };
}

/** Creates the user (and an empty company). The engine returns no session: sign in afterwards. */
export async function signup(input: SignupInput): Promise<void> {
  await publicRequest('POST', '/api/auth/signup', {
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    email: input.email.trim(),
    password: input.password,
  });
}

export async function confirmEmail(email: string, token: string): Promise<void> {
  await publicRequest('POST', '/api/auth/signup/verify', { email, token });
}

/** Mails a new confirmation link to the signed-in user. */
export async function resendConfirmation(): Promise<void> {
  await request('POST', '/api/auth/signup/verify/resend');
}

export async function getAccount(): Promise<UserAccount> {
  const raw = await request<{
    id: number;
    firstName?: string | null;
    lastName?: string | null;
    email: string;
    verified?: boolean | null;
  }>('GET', '/api/auth/account');
  return {
    id: raw.id,
    firstName: raw.firstName ?? '',
    lastName: raw.lastName ?? '',
    email: raw.email,
    // Older engines leave `verified` out when confirmation is off; only an explicit false means "not yet".
    verified: raw.verified !== false,
  };
}

/** Always succeeds for a well-formed email: the engine does not say whether the account exists. */
export async function sendResetLink(email: string): Promise<void> {
  await publicRequest('POST', '/api/auth/send_reset_password', { email: email.trim() });
}

export async function resetPassword(token: string, password: string): Promise<void> {
  await publicRequest('POST', `/api/auth/reset_password/${seg(token)}`, { password });
}

export async function checkInvite(token: string): Promise<InviteCheck> {
  const raw = await publicRequest<{
    inviteToken?: { email?: string };
    orgName?: string | null;
    acceptMode?: InviteAcceptMode;
  }>('GET', `/api/invite/check/${seg(token)}`);
  return {
    email: raw?.inviteToken?.email ?? '',
    organizationName: raw?.orgName ?? '',
    acceptMode: raw?.acceptMode ?? 'new_account',
  };
}

/** Joins the company as the signed-in user. Returns the company to switch to. */
export async function joinInvite(token: string): Promise<string> {
  const raw = await request<{ organizationId: string }>('POST', '/api/invite/join/{token}', {
    path: { token },
  });
  return String(raw.organizationId);
}

/** Joins with an existing account after setting a new password for it. Returns the company. */
export async function claimInvite(token: string, password: string): Promise<string> {
  const raw = await publicRequest<{ organizationId: string }>('POST', `/api/invite/claim/${seg(token)}`, {
    password,
  });
  return String(raw.organizationId);
}

export async function acceptInvite(token: string, input: AcceptInviteInput): Promise<void> {
  await publicRequest('POST', `/api/invite/accept/${seg(token)}`, {
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    password: input.password,
  });
}

export async function currentOrganization(): Promise<OrganizationStatus> {
  const raw = await request<{
    organizationId?: string;
    isReady?: boolean;
    isBuildRunning?: boolean;
    buildJobId?: string | number | null;
    metadata?: { name?: string | null } | null;
  }>('GET', '/api/organization/current');
  return {
    organizationId: String(raw.organizationId ?? ''),
    name: raw.metadata?.name ?? '',
    isReady: Boolean(raw.isReady),
    isBuildRunning: Boolean(raw.isBuildRunning),
    buildJobId: raw.buildJobId == null || raw.buildJobId === '' ? null : String(raw.buildJobId),
  };
}

/**
 * The build request body, shared by first-time setup (`POST /api/organization/build`) and adding another company
 * (`POST /api/workspaces`), so both send the same fields.
 */
export function toBuildBody(input: BuildOrganizationInput) {
  const industry = input.industry?.trim();
  return {
    name: input.name.trim(),
    ...(industry ? { industry } : {}),
    location: input.country,
    baseCurrency: input.baseCurrency,
    timezone: input.timezone,
    fiscalYear: input.fiscalYearStart,
    language: 'en',
  };
}

/**
 * Starts the company build; returns the job id to poll. `organizationId` builds another of the user's companies
 * (retrying a new company whose build failed) instead of the open one.
 */
export async function buildOrganization(
  input: BuildOrganizationInput,
  organizationId?: string,
): Promise<string> {
  const raw = await request<{ data?: { jobId?: string | number } }>('POST', '/api/organization/build', {
    body: toBuildBody(input),
    ...(organizationId ? { organizationId } : {}),
  });
  return String(raw?.data?.jobId ?? '');
}

/** A build job answer (`/organization/build/:id` or `/workspaces/build/:id`), after camelising. */
export interface RawBuildJob {
  id?: string | number;
  progress?: number;
  isCompleted?: boolean;
  isRunning?: boolean;
  isWaiting?: boolean;
  isFailed?: boolean;
}

export function mapBuildJob(raw: RawBuildJob, jobId: string): BuildJobStatus {
  const state: BuildJobState = raw.isFailed
    ? 'failed'
    : raw.isCompleted
      ? 'completed'
      : raw.isRunning
        ? 'running'
        : 'waiting';
  return { id: String(raw.id ?? jobId), state, progress: Number(raw.progress ?? 0) };
}

export async function buildJobStatus(jobId: string): Promise<BuildJobStatus> {
  const raw = await request<RawBuildJob>('GET', '/api/organization/build/{buildJobId}', {
    path: { buildJobId: jobId },
  });
  return mapBuildJob(raw, jobId);
}
