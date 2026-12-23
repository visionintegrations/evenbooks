/**
 * Role permissions for any screen: `useCan()` gives `can(subject, action)` with the engine's subject/action names
 * (e.g. `can('Bill', 'Create')`). It only hides what the role can't do; the engine still checks every request.
 *
 * - While the role is loading, every check is false (actions appear once it is known, never flash then vanish).
 * - If the role can't be read (boot fetch failed or returned no list), every check is true: the engine decides.
 * - The role is cached per session and dropped when the session changes (main.tsx + the query cache clear).
 */
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';

export interface Ability {
  subject: string;
  action: string;
}

/** The role couldn't be read: allow everything and let the engine refuse. */
export const UNREADABLE = null;

/** The role's abilities; null when they couldn't be read; undefined while loading. */
export type Role = Ability[] | null | undefined;

export type Can = (subject: string, action: string) => boolean;

export function can(role: Role, subject: string, action: string): boolean {
  if (role === undefined) return false;
  if (role === null) return true;
  return role.some(
    (a) =>
      (a.subject === 'all' && a.action === 'manage') ||
      (a.subject === subject && (a.action === action || a.action === 'manage')),
  );
}

export function canWith(role: Role): Can {
  return (subject, action) => can(role, subject, action);
}

/** `can(subject, action)` for the signed-in user (sample data: everything). */
export function useCan(): Can {
  const role = useQuery(q.abilities());
  return canWith(role.data);
}

/**
 * The three Preferences permissions behind the settings screens: company details, payments and features
 * (`company`), the closing date, and the accounting set-up (currencies, classes, templates, numbering, …).
 */
export function settingsAccess(can: Can) {
  return {
    company: can('Preferences', 'Mutate'),
    closingDate: can('Preferences', 'manage-closing-date'),
    accounting: can('Preferences', 'manage-accounting-settings'),
  };
}

export const useSettingsAccess = () => settingsAccess(useCan());
