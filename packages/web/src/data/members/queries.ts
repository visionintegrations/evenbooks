/** TanStack Query definitions for users, roles and the profile (keys start with 'members'). */
import { queryOptions } from '@tanstack/react-query';
import { membersDs } from './source';

export const memberKeys = {
  all: ['members'] as const,
  me: ['members', 'me'] as const,
  users: ['members', 'users'] as const,
  roles: ['members', 'roles'] as const,
  role: (id: number) => ['members', 'roles', id] as const,
  schema: ['members', 'permissions-schema'] as const,
};

export const membersQ = {
  me: () =>
    queryOptions({ queryKey: memberKeys.me, queryFn: () => membersDs().currentUser(), staleTime: 60_000 }),
  users: () => queryOptions({ queryKey: memberKeys.users, queryFn: () => membersDs().listUsers() }),
  roles: () => queryOptions({ queryKey: memberKeys.roles, queryFn: () => membersDs().listRoles() }),
  role: (id: number) =>
    queryOptions({ queryKey: memberKeys.role(id), queryFn: () => membersDs().getRole(id) }),
  schema: () =>
    queryOptions({
      queryKey: memberKeys.schema,
      queryFn: () => membersDs().permissionsSchema(),
      staleTime: 5 * 60_000,
    }),
};
