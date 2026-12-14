/**
 * Pure helpers for the send dialog (M8 P3): address lists typed as text, and the draft check.
 */
import type { MailDraft } from '@/data/send';

/** Plain address check, same shape the engine accepts (one `@`, a dotted domain, no spaces). */
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
export const MAX_ADDRESSES = 50;

/** "a@x.io, b@y.io; c@z.io" → trimmed, de-duplicated (case-insensitive) list. */
export function parseAddresses(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,;\s]+/)) {
    const a = part.trim();
    if (a && !out.some((o) => o.toLowerCase() === a.toLowerCase())) out.push(a);
  }
  return out;
}

export const formatAddresses = (list: readonly string[]) => list.join(', ');

export const invalidAddresses = (list: readonly string[]) => list.filter((a) => !EMAIL.test(a));

/** First problem with the draft, or null when it can be sent. */
export function draftError(d: MailDraft, opts: { requireTo?: boolean } = {}): string | null {
  if (opts.requireTo !== false && d.to.length === 0) return 'Enter at least one email address in To.';
  if (d.to.length > MAX_ADDRESSES || d.cc.length > MAX_ADDRESSES)
    return `Use at most ${MAX_ADDRESSES} addresses per field.`;
  const bad = invalidAddresses([...d.to, ...d.cc]);
  if (bad.length) return `Check ${bad.length === 1 ? 'this address' : 'these addresses'}: ${bad.join(', ')}`;
  if (!d.subject.trim()) return 'Enter a subject.';
  return null;
}

/** Statement email defaults (the engine has no mail-state endpoint for statements). */
export function statementDraft(email: string, companyName: string | null, statementDate: string): MailDraft {
  const from = companyName ? ` from ${companyName}` : '';
  return {
    to: email ? [email] : [],
    cc: [],
    subject: `Statement${from} as of ${statementDate}`,
    message: `Please find your statement attached. Contact us with any questions.\n\nThank you.`,
    attachPdf: true,
  };
}
