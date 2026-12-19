/** System admin: the operator's view and switches. Own endpoints under `/api/ob/system` (docs/evenbooks/SYSTEM_ADMIN.md). */
import { request } from './http';

export type SystemCompanyState = 'active' | 'inactive' | 'deleting' | 'building' | 'not_set_up';

export interface SystemCompany {
  id: number;
  name: string | null;
  createdAt: string | null;
  memberCount: number;
  lastSignInAt: string | null;
  state: SystemCompanyState;
  /** Set while the operator has the company suspended, whatever its state. */
  suspension: Suspension | null;
  /** Provider notices not applied yet: how many, never what they say. */
  heldEvents: HeldEvents;
}

export interface Suspension {
  suspendedAt: string;
  reason: string;
}

export interface HeldEvents {
  waiting: number;
  failed: number;
}

export interface SystemStatus {
  version: string;
  migrations: {
    state: 'up_to_date' | 'pending' | 'unknown';
    appliedCount: number | null;
    pendingCount: number | null;
  };
  lastBackup: {
    result: 'success' | 'failed' | 'unknown';
    finishedAt: string | null;
    sizeBytes: number | null;
  };
}

export async function listSystemCompanies(): Promise<SystemCompany[]> {
  const raw = await request<{ companies?: SystemCompany[] }>('GET', '/api/ob/system/companies');
  // Older answers have neither field: no suspension, nothing held.
  return (raw?.companies ?? []).map((c) => ({
    ...c,
    suspension: c.suspension ?? null,
    heldEvents: c.heldEvents ?? { waiting: 0, failed: 0 },
  }));
}

export function getSystemStatus(): Promise<SystemStatus> {
  return request<SystemStatus>('GET', '/api/ob/system/status');
}

// ---- Company creation -------------------------------------------------------------------------------------------

export interface CompanyCreation {
  /** What applies now. */
  state: 'open' | 'closed';
  /** What was chosen here; `unknown` when the server cannot read it. */
  setting: 'open' | 'closed' | 'unknown';
  /** `SIGNUP_DISABLED=true` keeps it closed. */
  forcedByEnv: boolean;
  /** While closed, some emails are still let in. */
  hasExceptions: boolean;
}

export function getCompanyCreation(): Promise<CompanyCreation> {
  return request<CompanyCreation>('GET', '/api/ob/system/company-creation');
}

export function setCompanyCreation(state: 'open' | 'closed', reason: string): Promise<CompanyCreation> {
  return request<CompanyCreation>('PUT', '/api/ob/system/company-creation', { body: { state, reason } });
}

// ---- Suspend and reactivate -------------------------------------------------------------------------------------

export interface SuspensionResult {
  id: number;
  suspension: Suspension | null;
}

export function suspendCompany(id: number, reason: string, confirm: string): Promise<SuspensionResult> {
  return request<SuspensionResult>('PUT', '/api/ob/system/companies/{id}/suspend', {
    path: { id },
    body: { reason, confirm },
  });
}

export function reactivateCompany(id: number, reason: string, confirm: string): Promise<SuspensionResult> {
  return request<SuspensionResult>('PUT', '/api/ob/system/companies/{id}/reactivate', {
    path: { id },
    body: { reason, confirm },
  });
}

// ---- Feedback ---------------------------------------------------------------------------------------------------

export type FeedbackState = 'pending' | 'sending' | 'posting' | 'sent' | 'failed' | 'unknown';

export interface SystemFeedback {
  id: number;
  kind: 'problem' | 'idea';
  message: string;
  page: string;
  appVersion: string;
  companyId: number | null;
  userId: number;
  state: FeedbackState;
  attempts: number;
  lastError: string | null;
  issueNumber: number | null;
  reference: string | null;
  canResend: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  sentAt: string | null;
}

export interface SystemFeedbackPage {
  sendingConfigured: boolean;
  feedback: SystemFeedback[];
  page: number;
  pageSize: number;
  total: number;
}

export async function listSystemFeedback(page = 1, pageSize = 25): Promise<SystemFeedbackPage> {
  const raw = await request<Partial<SystemFeedbackPage>>('GET', '/api/ob/system/feedback', {
    query: { page, page_size: pageSize },
  });
  return {
    sendingConfigured: raw?.sendingConfigured ?? false,
    feedback: raw?.feedback ?? [],
    page: raw?.page ?? page,
    pageSize: raw?.pageSize ?? pageSize,
    total: raw?.total ?? 0,
  };
}

export function resendFeedback(
  id: number,
  attempts: number,
  checked: boolean,
): Promise<{ id: number; state: 'pending'; queued: boolean }> {
  return request('POST', '/api/ob/system/feedback/{id}/resend', {
    path: { id },
    body: checked ? { attempts, checked: true } : { attempts },
  });
}

// ---- Mail -------------------------------------------------------------------------------------------------------

export type MailFailureCode =
  | 'MAIL_LOGIN_FAILED'
  | 'MAIL_CONNECTION_FAILED'
  | 'MAIL_TIMED_OUT'
  | 'MAIL_TLS_FAILED'
  | 'MAIL_ADDRESS_REFUSED'
  | 'MAIL_MESSAGE_REFUSED'
  | 'MAIL_FAILED';

export interface SystemMail {
  configured: boolean;
  host: string | null;
  port: number | null;
  secure: boolean;
  fromDomain: string | null;
  failures: {
    failedAt: string | null;
    errorCode: MailFailureCode;
    smtpStatus: number | null;
    recipientDomain: string | null;
  }[];
}

export async function getSystemMail(): Promise<SystemMail> {
  const raw = await request<SystemMail>('GET', '/api/ob/system/mail');
  return { ...raw, failures: raw?.failures ?? [] };
}

export function sendTestMail(): Promise<{ sent: boolean }> {
  return request('POST', '/api/ob/system/mail/test');
}

// ---- Program name -----------------------------------------------------------------------------------------------

export interface AppNameSetting {
  /** What users see now. */
  name: string;
  /** No custom name is set (or it cannot be read). */
  isDefault: boolean;
  defaultName: string;
}

export function getAppNameSetting(): Promise<AppNameSetting> {
  return request<AppNameSetting>('GET', '/api/ob/system/app-name');
}

/** `name: null` goes back to the default. */
export function setAppNameSetting(name: string | null, reason: string): Promise<AppNameSetting> {
  return request<AppNameSetting>('PUT', '/api/ob/system/app-name', { body: { name, reason } });
}
