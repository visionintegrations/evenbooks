/** Wording and small rules for the API keys screen (P10a). Our own words; it describes only what the engine does. */
import type { ApiKey } from '@/data/engine/api-keys';

export const ADMIN_ONLY_KEYS = 'Only company administrators can see and manage API keys.';

/** What the engine does with keys (ADR-0003 G32). Keys have no scopes, so nothing here offers or implies any. */
export const HOW_KEYS_WORK: readonly string[] = [
  'A key acts as the person who created it, with that person’s role. What it does is recorded as theirs.',
  'A key stops working when that person is made inactive or removed from this company.',
  'All of a person’s keys are revoked when they reset a forgotten password, sign out everywhere, or turn off two-step verification, and when an administrator resets their two-step verification. Changing a password from My profile keeps them.',
  'A key can’t be limited to some data or actions. Give it only to programs you trust with that access.',
];

export const keyLabel = (k: Pick<ApiKey, 'name' | 'token'>): string =>
  k.name.trim() || k.token || 'Unnamed key';

/** Date only, in the reader's locale; `empty` when missing or unreadable. */
export function keyDate(iso: string | null, empty: string): string {
  if (!iso) return empty;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return empty;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
