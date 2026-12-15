/**
 * Manage users (M8 P5b, design/m8-p5-users-profile.md): Gear → Your company → Manage users. Users and Roles tabs,
 * Add user (invite) and New role. A non-admin sees the lists read-only. The engine checks every request.
 */
import { useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { membersQ } from '@/data/members/queries';
import { GuardedButton } from './parts';
import { RolesTab } from './RolesTab';
import { UsersTab } from './UsersTab';
import { InviteUserDialog } from './UserDialogs';
import { ADMIN_ONLY, canManage } from './user-rules';
import { useViewer } from './use-viewer';

type Tab = 'users' | 'roles';

export function ManageUsersPage() {
  const search = useSearch({ strict: false }) as { tab?: string };
  const navigate = useNavigate();
  const viewer = useViewer();
  const tab: Tab = search.tab === 'roles' && viewer.canViewRoles ? 'roles' : 'users';
  const manage = canManage(viewer);
  const roles = useQuery({ ...membersQ.roles(), enabled: viewer.isAdmin });
  const [inviting, setInviting] = useState(false);

  return (
    <div className="mx-auto max-w-[1280px] space-y-4 px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Manage users</h1>
          <p className="mt-0.5 text-sm text-muted">
            Who can open this company, and what each role lets them do.
          </p>
        </div>
        {tab === 'users' ? (
          <GuardedButton
            variant="cta"
            disabled={!manage.enabled}
            reason={manage.reason}
            onClick={() => setInviting(true)}
          >
            Add user
          </GuardedButton>
        ) : (
          <GuardedButton
            variant="cta"
            disabled={!manage.enabled}
            reason={manage.reason}
            onClick={() => void navigate({ to: '/settings/users/roles/new' })}
          >
            New role
          </GuardedButton>
        )}
      </div>
      {!viewer.loading && !viewer.isAdmin ? (
        <p
          role="note"
          className="flex items-center gap-2 rounded-md border border-border bg-surface-2 px-4 py-2.5 text-sm"
        >
          <Info className="size-4 shrink-0 text-info" aria-hidden />
          {ADMIN_ONLY}
        </p>
      ) : null}
      <Tabs
        value={tab}
        onValueChange={(v) =>
          void navigate({ to: '/settings/users', search: { tab: v === 'roles' ? 'roles' : undefined } })
        }
      >
        <TabsList>
          <TabsTrigger value="users">Users</TabsTrigger>
          {viewer.canViewRoles ? <TabsTrigger value="roles">Roles</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="users" className="pt-4">
          <UsersTab viewer={viewer} />
        </TabsContent>
        {viewer.canViewRoles ? (
          <TabsContent value="roles" className="pt-4">
            <RolesTab viewer={viewer} />
          </TabsContent>
        ) : null}
      </Tabs>
      {inviting ? (
        <InviteUserDialog open roles={roles.data ?? []} onClose={() => setInviting(false)} />
      ) : null}
    </div>
  );
}
