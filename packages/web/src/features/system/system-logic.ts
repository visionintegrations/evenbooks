import type {
  FeedbackState,
  MailFailureCode,
  SystemCompany,
  SystemCompanyState,
  SystemFeedback,
  SystemStatus,
} from '@/data/engine/system-admin';
import { ApiError } from '@/lib/api/errors';

/** A backup older than this is out of date, whatever its last result was. */
export const BACKUP_STALE_HOURS = 48;
export const PAGE_SIZE = 25;

export type BackupLabel = 'Succeeded' | 'Failed' | 'Out of date' | 'Unknown';

export function backupLabel(b: SystemStatus['lastBackup'], now: number = Date.now()): BackupLabel {
  if (b.result === 'unknown' || !b.finishedAt) return 'Unknown';
  const t = Date.parse(b.finishedAt);
  if (Number.isNaN(t)) return 'Unknown';
  if (b.result === 'failed') return 'Failed';
  return now - t > BACKUP_STALE_HOURS * 3600_000 ? 'Out of date' : 'Succeeded';
}

export const STATE_LABEL: Record<SystemCompanyState, string> = {
  active: 'Active',
  inactive: 'Inactive',
  deleting: 'Being deleted',
  building: 'Being set up',
  not_set_up: 'Not set up',
};

export function dateTime(iso: string | null, empty = 'Unknown', withZone = false): string {
  if (!iso) return empty;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return empty;
  return d.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: withZone ? 'long' : 'short',
  });
}

export function fileSize(bytes: number | null): string {
  if (bytes === null) return 'Unknown';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return i === 0 ? `${n} bytes` : `${n.toFixed(1)} ${units[i]}`;
}

export type SortKey = 'name' | 'createdAt' | 'memberCount' | 'lastSignInAt' | 'state';
export interface Sort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

export function filterAndSort(rows: SystemCompany[], search: string, sort: Sort): SystemCompany[] {
  const needle = search.trim().toLowerCase();
  const kept = needle ? rows.filter((r) => (r.name ?? '').toLowerCase().includes(needle)) : rows;
  const sign = sort.dir === 'asc' ? 1 : -1;
  const value = (r: SystemCompany): string | number | null => {
    if (sort.key === 'name') return (r.name ?? '').toLowerCase() || null;
    if (sort.key === 'createdAt' || sort.key === 'lastSignInAt') {
      const t = r[sort.key] ? Date.parse(r[sort.key]!) : NaN;
      return Number.isNaN(t) ? null : t;
    }
    if (sort.key === 'state') return (STATE_LABEL[r.state] ?? 'Unknown').toLowerCase();
    return r[sort.key];
  };
  return [...kept].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === y) return a.id - b.id;
    if (x === null) return 1; // unknown values always last
    if (y === null) return -1;
    return (x < y ? -1 : 1) * sign;
  });
}

export const REASON_MAX = 255;

/** What to type to confirm a change to a company: its name, or its id when it has none. */
export const confirmTextOf = (c: Pick<SystemCompany, 'id' | 'name'>): string => c.name ?? String(c.id);

export const companyLabel = (c: Pick<SystemCompany, 'id' | 'name'>): string => c.name ?? `Company ${c.id}`;

/** Plain wording for every refusal of the system admin API. Anything else keeps the app's own message. */
const ADMIN_ERRORS: Record<string, string> = {
  REASON_REQUIRED: 'Enter a reason. It is kept in the record of changes.',
  REASON_TOO_LONG: `Keep the reason to ${REASON_MAX} characters or fewer.`,
  STATE_INVALID: 'Choose open or closed.',
  FORCED_BY_ENV:
    'The server settings keep company creation closed (SIGNUP_DISABLED). Change the setting and restart the server to open it.',
  SUSPEND_DISABLED:
    'Suspending companies is turned off in the server settings. Turn it on there, restart the server, then try again.',
  ORGANIZATION_REQUIRED: 'Open one of your own companies first, then try again.',
  COMPANY_NOT_FOUND: 'That company no longer exists, or is being deleted. Reload the list.',
  OWN_COMPANY: 'You can’t suspend the company you are signed in to. Switch to another company first.',
  CONFIRMATION_MISMATCH: 'The name you typed doesn’t match. Type it exactly as shown.',
  FEEDBACK_NOT_CONFIGURED: 'Sending feedback to GitHub isn’t set up on this server.',
  FEEDBACK_NOT_FOUND: 'That message no longer exists. Reload the list.',
  ALREADY_SENT: 'This message already has a GitHub issue.',
  IN_PROGRESS: 'This message is being sent right now. Wait a minute, then reload the list.',
  FEEDBACK_CHANGED: 'This message was sent again since you loaded the list. Reload the list and look again.',
  CHECK_REQUIRED: 'GitHub may already have this issue. Look for its reference there first, then confirm.',
  MAIL_NOT_CONFIGURED: 'Email isn’t set up on this server. Set MAIL_HOST and restart the server.',
  TOO_MANY_TESTS:
    'You have sent three test messages in this 10-minute window. Wait up to 10 minutes, then try again.',
  LIMIT_UNAVAILABLE:
    'Test messages are off for now, because the limit can’t be checked (Redis can’t be reached).',
  MAIL_LOGIN_FAILED: 'The mail server refused the user name or password.',
  MAIL_CONNECTION_FAILED: 'The mail server can’t be reached. Check the host and port.',
  MAIL_TIMED_OUT: 'The mail server didn’t answer within 20 seconds. The message may still arrive.',
  MAIL_TLS_FAILED:
    'No secure connection to the mail server. Check MAIL_SECURE and the port: a secure connection on a plain port fails this way.',
  MAIL_ADDRESS_REFUSED: 'The mail server refused the sender or the recipient address.',
  MAIL_MESSAGE_REFUSED: 'The mail server refused the message.',
  MAIL_FAILED: 'The message couldn’t be sent, for a reason the server can’t name.',
};

export const MAIL_FAILURE_LABEL = ADMIN_ERRORS as Record<MailFailureCode, string>;

export function adminErrorMessage(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (err instanceof ApiError) {
    for (const code of err.codes) if (ADMIN_ERRORS[code]) return ADMIN_ERRORS[code]!;
    if (err.status === 404) return 'The server doesn’t offer this to you. Reload the page.';
    return err.message || fallback;
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

export const hasCode = (err: unknown, code: string): boolean =>
  err instanceof ApiError && err.codes.includes(code);

export const FEEDBACK_STATE_LABEL: Record<FeedbackState, string> = {
  pending: 'Waiting to send',
  sending: 'Sending',
  posting: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  unknown: 'Unsure if sent',
};

export const FEEDBACK_STATE_TONE: Record<FeedbackState, 'neutral' | 'positive' | 'danger' | 'warning'> = {
  pending: 'neutral',
  sending: 'neutral',
  posting: 'neutral',
  sent: 'positive',
  failed: 'danger',
  unknown: 'warning',
};

export const feedbackKindLabel = (k: SystemFeedback['kind']): string => (k === 'idea' ? 'Idea' : 'Problem');

export const FEEDBACK_PAGE_SIZE = 25;

/** The held-event sentence of a reactivation, or null when nothing is held. */
export function heldSentence(h: { waiting: number; failed: number }): string | null {
  if (h.waiting === 0 && h.failed === 0) return null;
  const parts: string[] = [];
  if (h.waiting > 0) parts.push(`${h.waiting} payment or bank notice${h.waiting === 1 ? '' : 's'} waiting`);
  if (h.failed > 0) parts.push(`${h.failed} that could not be applied yet`);
  return `Held for this company: ${parts.join(' and ')}. They are applied after reactivation.`;
}
