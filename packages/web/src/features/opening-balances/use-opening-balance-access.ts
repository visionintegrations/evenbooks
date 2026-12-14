/**
 * Permission gate for the wizard: posting needs ManualJournal Create and Edit (the engine checks both).
 * Uses the shared role (`q.abilities()`) and `can` from `lib/permissions.ts`; the role query is read directly
 * (rather than `useCan()`) only to tell "still loading" apart from "denied".
 */
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';
import { can, type Role } from '@/lib/permissions';

export type Access = 'loading' | 'allowed' | 'denied';

export function accessFor(role: Role): Access {
  if (role === undefined) return 'loading';
  return can(role, 'ManualJournal', 'Create') && can(role, 'ManualJournal', 'Edit') ? 'allowed' : 'denied';
}

export function useOpeningBalanceAccess(): Access {
  const role = useQuery(q.abilities());
  // A failed read allows (the engine still refuses), as lib/permissions does.
  return accessFor(role.isError ? null : role.data);
}
