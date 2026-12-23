/** Manage users → Users tab (design/m8-p5-users-profile.md "Users tab"). */
import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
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
import { isInvitePending, type TeamUser } from '@/data/members/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { listMemberSecurity } from '@/lib/auth/two-step-api';
import { ConfirmDialog, GuardedButton } from './parts';
import { EditUserDialog } from './UserDialogs';
import {
  MENU_LABELS,
  STATUS_LABELS,
  displayName,
  rowActions,
  type MenuKind,
  type Viewer,
} from './user-rules';

const STATUS_TONE = {
  active: 'positive',
  invited: 'info',
  'invite-expired': 'warning',
  inactive: 'neutral',
} as const;

type Pending = { kind: MenuKind; user: TeamUser };

function confirmText(p: Pending): { title: string; body: string; confirm: string } | null {
  const name = displayName(p.user);
  if (p.kind === 'delete')
    return {
      title: 'Delete user',
      body: `Delete ${name}? They can no longer open this company. Transactions they entered keep their name.`,
      confirm: 'Delete user',
    };
  if (p.kind === 'cancel')
    return {
      title: 'Cancel invitation',
      body: `Cancel the invitation to ${p.user.email}? The link in their email will stop working.`,
      confirm: 'Cancel invitation',
    };
  if (p.kind === 'inactivate')
    return {
      title: 'Make inactive',
      body: `Make ${name} inactive? They can’t sign in to this company until someone makes them active again.`,
      confirm: 'Make inactive',
    };
  return null;
}

export function UsersTab({ viewer }: { viewer: Viewer }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const users = useQuery(membersQ.users());
  const roles = useQuery({ ...membersQ.roles(), enabled: viewer.isAdmin });
  // Two-step status: admins only; a refusal simply hides the column (design "Users tab").
  const security = useQuery({
    queryKey: ['security', 'members'],
    queryFn: listMemberSecurity,
    enabled: !sample && viewer.isAdmin,
    retry: false,
  });
  const [editing, setEditing] = useState<{ user: TeamUser; roleLocked: boolean } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const act = useMutation({
    mutationFn: async ({ kind, user }: Pending) => {
      const ds = membersDs();
      if (kind === 'delete' || kind === 'cancel') return ds.deleteUser(user.id);
      if (kind === 'inactivate') return ds.inactivateUser(user.id);
      if (kind === 'activate') return ds.activateUser(user.id);
      return ds.resendInvite(user.id);
    },
    onSuccess: (_d, { kind, user }) => {
      const name = displayName(user);
      const done: Record<MenuKind, string> = {
        delete: `${name} was deleted`,
        cancel: `Invitation to ${user.email} cancelled`,
        inactivate: `${name} is now inactive`,
        activate: `${name} is now active`,
        resend: `Invitation sent again to ${user.email}`,
      };
      toast(done[kind]);
      setPending(null);
      void queryClient.invalidateQueries({ queryKey: memberKeys.users });
      if (kind === 'delete' || kind === 'cancel')
        void queryClient.invalidateQueries({ queryKey: memberKeys.roles });
    },
    onError: (err, p) => {
      // A deletion that failed halfway already made the user inactive.
      if (p.kind === 'delete' || p.kind === 'cancel')
        void queryClient.invalidateQueries({ queryKey: memberKeys.users });
      if (!confirmText(p)) toast(errorMessage(err), 'error');
    },
  });

  const run = (p: Pending) => {
    act.reset();
    if (confirmText(p)) setPending(p);
    else act.mutate(p);
  };

  if (users.isPending) return <Loading />;
  if (users.isError) return <LoadError error={users.error} onRetry={() => void users.refetch()} />;

  const twoStep = security.data
    ? new Map(security.data.map((m) => [m.userId, m.twoFactorEnabled] as const))
    : null;
  const text = pending ? confirmText(pending) : null;

  return (
    <>
      <div className="relative overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-sm" aria-label="Users">
          <thead className="border-b border-border bg-surface-2 text-left text-xs uppercase tracking-wide text-subtle">
            <tr>
              <th className="px-4 py-2 font-semibold">Name</th>
              <th className="px-4 py-2 font-semibold">Email</th>
              <th className="px-4 py-2 font-semibold">Role</th>
              <th className="px-4 py-2 font-semibold">Status</th>
              {twoStep ? (
                <th className="px-4 py-2 font-semibold">
                  Two-step{' '}
                  <Link
                    to="/settings"
                    search={{ tab: 'advanced' }}
                    className="ml-1 normal-case tracking-normal text-primary hover:underline"
                  >
                    Manage two-step
                  </Link>
                </th>
              ) : null}
              <th className="px-4 py-2 text-right font-semibold">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {users.data.map((u) => {
              const a = rowActions(u, viewer);
              const on = u.systemUserId !== null ? twoStep?.get(u.systemUserId) : undefined;
              return (
                <tr key={u.id} data-testid={`user-row-${u.email}`}>
                  <td className="px-4 py-2.5">
                    <span className={isInvitePending(u.status) ? 'text-muted' : 'font-medium'}>
                      {displayName(u)}
                    </span>
                    {u.isOwner ? (
                      <Badge tone="primary" className="ml-2">
                        Owner
                      </Badge>
                    ) : null}
                    {a.self ? <span className="ml-2 text-xs text-muted">(you)</span> : null}
                    {isInvitePending(u.status) ? (
                      <span className="block text-xs text-muted">
                        {u.status === 'invited' ? 'Invitation sent' : 'The invitation link no longer works'}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2.5">{u.email}</td>
                  <td className="px-4 py-2.5">{u.roleName}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={STATUS_TONE[u.status]}>{STATUS_LABELS[u.status]}</Badge>
                  </td>
                  {twoStep ? (
                    <td className="px-4 py-2.5">{isInvitePending(u.status) ? '' : on ? 'On' : 'Off'}</td>
                  ) : null}
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      {a.edit ? (
                        <GuardedButton
                          variant="link"
                          size="sm"
                          disabled={!a.edit.enabled}
                          reason={a.edit.reason}
                          aria-label={`Edit ${displayName(u)}`}
                          onClick={() =>
                            a.edit?.kind === 'profile'
                              ? void navigate({ to: '/account/profile' })
                              : setEditing({ user: u, roleLocked: Boolean(a.edit?.roleLocked) })
                          }
                        >
                          Edit
                        </GuardedButton>
                      ) : null}
                      {a.menu.length ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`More actions for ${displayName(u)}`}
                            className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
                          >
                            <MoreHorizontal className="size-4" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-64">
                            {a.menu.map((m) => (
                              <DropdownMenuItem
                                key={m.kind}
                                disabled={!m.enabled}
                                title={m.reason}
                                className="flex-col items-start gap-0"
                                onSelect={() => run({ kind: m.kind, user: u })}
                              >
                                <span>{MENU_LABELS[m.kind]}</span>
                                {!m.enabled && m.reason ? (
                                  <span className="text-xs text-subtle">{m.reason}</span>
                                ) : null}
                              </DropdownMenuItem>
                            ))}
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
      <EditUserDialog
        user={editing?.user ?? null}
        roles={roles.data ?? []}
        roleLocked={editing?.roleLocked ?? false}
        onClose={() => setEditing(null)}
      />
      {pending && text ? (
        <ConfirmDialog
          open
          title={text.title}
          body={text.body}
          confirm={text.confirm}
          busy={act.isPending}
          error={act.error ? errorMessage(act.error) : null}
          onConfirm={() => act.mutate(pending)}
          onClose={() => setPending(null)}
        />
      ) : null}
    </>
  );
}
