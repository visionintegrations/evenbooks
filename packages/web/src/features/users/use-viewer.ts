import { useQuery } from '@tanstack/react-query';
import { membersQ } from '@/data/members/queries';
import { q } from '@/data/queries';
import { canWith } from '@/lib/permissions';
import { viewerFrom, type Viewer } from './user-rules';

/** The signed-in person as Manage users sees them: role loading, admin, owner, system user id. */
export function useViewer(): Viewer & { canViewRoles: boolean } {
  const role = useQuery(q.abilities());
  const me = useQuery(membersQ.me());
  const users = useQuery(membersQ.users());
  const can = canWith(role.data);
  const viewer = viewerFrom(can, role.isPending || me.isPending, users.data, me.data?.id ?? null);
  return { ...viewer, canViewRoles: can('Role', 'View') };
}
