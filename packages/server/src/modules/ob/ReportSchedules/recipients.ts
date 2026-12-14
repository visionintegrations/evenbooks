/**
 * Evenbooks M7.4e recipient policy (design Decision 2): a scheduled report may go only to active members of
 * the organization, or to an address whose domain is on the admin-managed allow-list (empty by default).
 * Anything else is refused when the schedule is saved and again when it is sent. Domains match exactly:
 * `example.com` does not allow `mail.example.com`.
 */
/** Dot-atom local part (no `%`, `!` or `/`; no leading, trailing or double dots), at most 64 characters. */
const EMAIL =
  /^(?=[^@]{1,64}@)[a-z0-9#$&'*+=?^_`{|}~-]+(?:\.[a-z0-9#$&'*+=?^_`{|}~-]+)*@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;
const DOMAIN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export type RejectReason = 'invalid' | 'not_allowed';

export interface RecipientPolicy {
  /** Lower-cased emails of active organization users. */
  orgEmails: ReadonlySet<string>;
  /** Lower-cased allowed domains. */
  allowedDomains: readonly string[];
}

export interface RecipientCheck {
  allowed: string[];
  rejected: { email: string; reason: RejectReason }[];
}

/** Lower-cased, trimmed address, or null when it is not a single plain address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s || s.length > 254) return null;
  return EMAIL.test(s) ? s : null;
}

export function normalizeDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase().replace(/^@/, '');
  if (!s || s.length > 253) return null;
  return DOMAIN.test(s) ? s : null;
}

export const domainOf = (email: string) =>
  email.slice(email.lastIndexOf('@') + 1);

/** Splits recipients into allowed (normalised, de-duplicated) and rejected. */
export function checkRecipients(
  list: readonly unknown[],
  policy: RecipientPolicy,
): RecipientCheck {
  const allowed: string[] = [];
  const rejected: RecipientCheck['rejected'] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const email = normalizeEmail(raw);
    if (!email) {
      rejected.push({
        email: String(raw ?? '').slice(0, 254),
        reason: 'invalid',
      });
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    if (
      policy.orgEmails.has(email) ||
      policy.allowedDomains.includes(domainOf(email))
    ) {
      allowed.push(email);
    } else {
      rejected.push({ email, reason: 'not_allowed' });
    }
  }
  return { allowed, rejected };
}
