import type { ObAuthEventType } from '@/modules/ob/Security/Security.constants';

/** Where a row of the audit log comes from. */
export type AuditLogSource = 'books' | 'security';

interface SecurityAuditEntry {
  /** Audit log subject key, `audit_log.subject.*`. */
  subject: string;
  /** Audit log action key, `audit_log.action.*`. */
  action: string;
  /**
   * The event is about another person: `actor_user_id` did it, and `user_id`
   * is the person it was done to.
   */
  aboutMember?: boolean;
}

/**
 * How each sign-in and security event reads in the audit log. Role changes
 * are null: the books' own audit log already has a row for them.
 */
export const SECURITY_AUDIT_EVENTS: Record<
  ObAuthEventType,
  SecurityAuditEntry | null
> = {
  signin_succeeded: { subject: 'SignIn', action: 'succeeded' },
  signin_failed: { subject: 'SignIn', action: 'failed' },
  mfa_challenge_failed: { subject: 'TwoStep', action: 'code_failed' },
  mfa_locked_out: { subject: 'TwoStep', action: 'locked_out' },
  mfa_enabled: { subject: 'TwoStep', action: 'turned_on' },
  mfa_disabled: { subject: 'TwoStep', action: 'turned_off' },
  mfa_reset_by_admin: {
    subject: 'TwoStep',
    action: 'reset_by_admin',
    aboutMember: true,
  },
  recovery_code_used: { subject: 'TwoStep', action: 'recovery_code_used' },
  password_reset_requested: { subject: 'Password', action: 'reset_requested' },
  password_reset_completed: { subject: 'Password', action: 'reset_completed' },
  password_changed: { subject: 'Password', action: 'changed' },
  sessions_revoked: { subject: 'Session', action: 'signed_out_everywhere' },
  user_invited: { subject: 'User', action: 'invited', aboutMember: true },
  user_added: { subject: 'User', action: 'added', aboutMember: true },
  user_invite_resent: {
    subject: 'User',
    action: 'invite_resent',
    aboutMember: true,
  },
  user_invite_cancelled: {
    subject: 'User',
    action: 'invite_cancelled',
    aboutMember: true,
  },
  user_role_changed: {
    subject: 'User',
    action: 'role_changed',
    aboutMember: true,
  },
  user_deleted: { subject: 'User', action: 'deleted', aboutMember: true },
  user_deactivated: {
    subject: 'User',
    action: 'inactivated',
    aboutMember: true,
  },
  user_activated: { subject: 'User', action: 'activated', aboutMember: true },
  role_created: null,
  role_edited: null,
  role_deleted: null,
};

const entries = Object.entries(SECURITY_AUDIT_EVENTS).filter(
  ([, entry]) => entry !== null,
) as Array<[ObAuthEventType, SecurityAuditEntry]>;

/** The events that match the subject and action filters (none set: all). */
export function matchingSecurityEvents(filter: {
  subject?: string[];
  action?: string[];
}): ObAuthEventType[] {
  return entries
    .filter(
      ([, entry]) =>
        (!filter.subject?.length || filter.subject.includes(entry.subject)) &&
        (!filter.action?.length || filter.action.includes(entry.action)),
    )
    .map(([event]) => event);
}

/** The events done by one person to another. */
export const MEMBER_EVENTS: ObAuthEventType[] = entries
  .filter(([, entry]) => entry.aboutMember)
  .map(([event]) => event);

/** Who did it: null when an administrator's action has no recorded actor. */
export function securityEventUserId(row: {
  event: ObAuthEventType;
  userId: number | null;
  actorUserId: number | null;
}): number | null {
  if (SECURITY_AUDIT_EVENTS[row.event]?.aboutMember) return row.actorUserId;
  return row.actorUserId ?? row.userId;
}

function parseDetail(detail: string | null): Record<string, unknown> | null {
  if (!detail) return null;
  try {
    const parsed: unknown = JSON.parse(detail);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The id, in the company's own user list, of the person a change was about. */
export function tenantUserIdOf(detail: string | null): number | null {
  const id = parseDetail(detail)?.tenant_user_id;
  return typeof id === 'number' ? id : null;
}

/** The detail fields a company may see. Everything else stays hidden. */
const VISIBLE_DETAIL = ['method', 'reason', 'from', 'to'];
const PLAIN_WORD = /^[a-z][a-z0-9_-]{0,39}$/i;

/**
 * The part of the stored detail that is safe to show: a fixed list of fields,
 * and only when the value is one plain word.
 */
export function visibleSecurityDetail(
  detail: string | null,
): Record<string, string> | null {
  const parsed = parseDetail(detail);
  if (!parsed) return null;

  const visible = VISIBLE_DETAIL.flatMap((key): Array<[string, string]> => {
    const value = parsed[key];
    return typeof value === 'string' && PLAIN_WORD.test(value)
      ? [[key, value]]
      : [];
  });
  return visible.length ? Object.fromEntries(visible) : null;
}

/** The sort key of one audit log row. */
export interface AuditLogKey {
  source: AuditLogSource;
  id: number;
  createdAt: Date | string;
}

/**
 * One page of two lists that are each sorted newest first (then highest id
 * first). Each list must hold at least its first `offset + limit` rows.
 */
export function mergeNewestFirst(
  books: AuditLogKey[],
  security: AuditLogKey[],
  offset: number,
  limit: number,
): AuditLogKey[] {
  const time = (key: AuditLogKey) => new Date(key.createdAt).getTime();
  const merged: AuditLogKey[] = [];
  let b = 0;
  let s = 0;
  while (
    merged.length < offset + limit &&
    (b < books.length || s < security.length)
  ) {
    const takeBooks =
      s >= security.length ||
      (b < books.length && time(books[b]) >= time(security[s]));
    merged.push(takeBooks ? books[b++] : security[s++]);
  }
  return merged.slice(offset);
}
