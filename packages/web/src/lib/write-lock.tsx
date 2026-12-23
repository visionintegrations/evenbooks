/**
 * Switches off the actions of a role that can change nothing (Read-only, or a custom view-only role). `Button` and
 * `DropdownMenuItem` consult it; plain `<button>`s and links ask `useWriteLock()`. Every other role sees no
 * difference: what one permission or another allows is checked where it matters (`useCan`). The engine still checks
 * every request.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';
import type { Role } from '@/lib/permissions';

/** Screens about the person, their companies or the installation, and public pages: a role doesn't cover them. */
const OWN_SCREENS = [
  'account',
  'preferences',
  'switch-company',
  'companies',
  'setup',
  'system',
  'feedback',
  'login',
  'signup',
  'auth',
  'verify-email',
  'forgot-password',
  'invoice',
  'estimate',
  'portal',
  'pay',
];

/** True when nothing the role holds changes company data. */
export function isViewOnly(role: Role): boolean {
  if (!role) return false;
  return role.every(
    ({ subject, action }) =>
      action === 'View' ||
      action === 'view-costs' ||
      // Report abilities name the report to read, apart from saving and scheduling.
      (subject === 'Report' && !/^(manage|schedule)/.test(action)),
  );
}

export function writeLocked(pathname: string, role: Role): boolean {
  const screen = pathname.split('/').filter(Boolean)[0] ?? '';
  return !OWN_SCREENS.includes(screen) && isViewOnly(role);
}

/** Screens that only add a record. A statement is a report to a view-only role, so it stays. */
export const isAddScreen = (pathname: string) =>
  !pathname.startsWith('/statements/') && /\/new\/?$|^\/(receive-payment|pay-bills)\/?$/.test(pathname);

const WriteLockContext = createContext(false);
export const useWriteLock = () => useContext(WriteLockContext);

export function WriteLockProvider({ pathname, children }: { pathname: string; children: ReactNode }) {
  const role = useQuery(q.abilities());
  // Nothing is locked while the role loads, so buttons don't flicker for people who may use them.
  return (
    <WriteLockContext.Provider value={writeLocked(pathname, role.data)}>{children}</WriteLockContext.Provider>
  );
}

const CHANGING =
  /^(accept|activate|add|adjust|apply|approve|cancel(?= )|categorize|close(?= )|clear row|connect|convert|create|deactivate|delete|duplicate|edit|email|end schedule|exclude|file return|give a refund|import|link|make|mark|match|merge|new|pause|pay|receive|record|refund|reject|remove|reopen|re-open|resend|reset|resume|reverse|revoke|run now|save|send|share\b(?! with)|skip|split|submit|transfer|turn (on|off)|undo|unmatch|update|upload|use|void|write (off|check)|copy(?! link))\b/i;

const textOf = (node: ReactNode): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node)
    return textOf((node.props as { children?: ReactNode }).children);
  return '';
};

/** A command that changes something, judged by its label (View, Print, Export … stay). */
export const isChangingCommand = (children: ReactNode) => CHANGING.test(textOf(children).trim());
