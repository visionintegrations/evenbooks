/** Manage users → Roles tab (design/m8-p5-users-profile.md "Roles tab"). */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { memberKeys, membersQ } from '@/data/members/queries';
import { membersDs } from '@/data/members/source';
import type { TeamRole } from '@/data/members/types';
import { errorMessage } from '@/lib/api/errors';
import { ConfirmDialog } from './parts';
import { roleActions, roleUserCounts, type Viewer } from './user-rules';

export function RolesTab({ viewer }: { viewer: Viewer }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const roles = useQuery(membersQ.roles());
  const users = useQuery(membersQ.users());
  const [deleting, setDeleting] = useState<TeamRole | null>(null);
  const del = useMutation({
    mutationFn: (role: TeamRole) => membersDs().deleteRole(role.id),
    onSuccess: (_d, role) => {
      toast(`Role “${role.name}” deleted`);
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: memberKeys.roles });
    },
  });

  if (roles.isPending) return <Loading />;
  if (roles.isError) return <LoadError error={roles.error} onRetry={() => void roles.refetch()} />;
  const counts = roleUserCounts(users.data ?? []);

  return (
    <>
      <div className="relative overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-sm" aria-label="Roles">
          <thead className="border-b border-border bg-surface-2 text-left text-xs uppercase tracking-wide text-subtle">
            <tr>
              <th className="px-4 py-2 font-semibold">Role</th>
              <th className="px-4 py-2 font-semibold">Description</th>
              <th className="px-4 py-2 text-right font-semibold">Users</th>
              <th className="px-4 py-2 font-semibold">Type</th>
              <th className="px-4 py-2 text-right font-semibold">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {roles.data.map((r) => {
              const count = counts.get(r.id) ?? 0;
              const a = roleActions(r, count, viewer);
              return (
                <tr key={r.id} data-testid={`role-row-${r.name}`}>
                  <td className="px-4 py-2.5 font-medium">
                    <Link
                      to="/settings/users/roles/$roleId"
                      params={{ roleId: String(r.id) }}
                      className="text-primary hover:underline"
                    >
                      {r.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-muted">
                    {r.slug === 'admin' ? 'Full access to everything' : r.description}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{users.data ? count : ''}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={r.predefined ? 'neutral' : 'info'}>
                      {r.predefined ? 'Built-in' : 'Custom'}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      <Link
                        to="/settings/users/roles/$roleId"
                        params={{ roleId: String(r.id) }}
                        aria-label={`${a.open === 'edit' ? 'Edit' : 'View'} ${r.name}`}
                        className="px-2 text-[13px] font-medium text-primary hover:underline"
                      >
                        {a.open === 'edit' ? 'Edit' : 'View'}
                      </Link>
                      {a.delete ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`More actions for ${r.name}`}
                            className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
                          >
                            <MoreHorizontal className="size-4" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-64">
                            <DropdownMenuItem
                              disabled={!a.delete.enabled}
                              title={a.delete.reason}
                              className="flex-col items-start gap-0"
                              onSelect={() => {
                                del.reset();
                                setDeleting(r);
                              }}
                            >
                              <span>Delete</span>
                              {!a.delete.enabled && a.delete.reason ? (
                                <span className="text-xs text-subtle">{a.delete.reason}</span>
                              ) : null}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : (
                        <span className="inline-block w-7" />
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {deleting ? (
        <ConfirmDialog
          open
          title="Delete role"
          body={`Delete the role “${deleting.name}”? This can’t be undone.`}
          confirm="Delete role"
          busy={del.isPending}
          error={del.error ? errorMessage(del.error) : null}
          onConfirm={() => del.mutate(deleting)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </>
  );
}
