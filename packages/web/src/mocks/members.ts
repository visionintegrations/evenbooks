/**
 * Sample-data users, roles and profile (M8 P5b) for demo sessions. In memory, invented people. It mirrors the
 * engine's main member rules (self, owner, built-in roles, roles in use) so the screens behave the same.
 */
import type { MembersSource } from '@/data/members/source';
import {
  isInvitePending,
  type CurrentUser,
  type PermissionSubject,
  type TeamRole,
  type TeamUser,
} from '@/data/members/types';
import { ApiError } from '@/lib/api/errors';
import { CURRENT_USER } from './fixtures/company';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const refuse = (code: string, message: string, status = 400) =>
  Promise.reject(new ApiError(message, status, [code]));

const SCHEMA: PermissionSubject[] = [
  {
    subject: 'SaleInvoice',
    label: 'Invoices',
    abilities: [
      { key: 'View', label: 'View', default: true },
      { key: 'Create', label: 'Create', default: false },
      { key: 'Edit', label: 'Edit', default: false },
      { key: 'Delete', label: 'Delete', default: false },
    ],
  },
  {
    subject: 'Customer',
    label: 'Customers',
    abilities: [
      { key: 'View', label: 'View', default: true },
      { key: 'Create', label: 'Create', default: false },
      { key: 'Edit', label: 'Edit', default: false },
      { key: 'Delete', label: 'Delete', default: false },
    ],
  },
  {
    subject: 'Bill',
    label: 'Bills',
    abilities: [
      { key: 'View', label: 'View', default: false },
      { key: 'Create', label: 'Create', default: false },
      { key: 'Edit', label: 'Edit', default: false },
      { key: 'Delete', label: 'Delete', default: false },
    ],
  },
  {
    subject: 'Preferences',
    label: 'Settings',
    abilities: [
      { key: 'Mutate', label: 'Change company settings', default: false },
      { key: 'manage-closing-date', label: 'Change the closing date and lock transactions', default: false },
      {
        key: 'manage-accounting-settings',
        label: 'Change accounting settings (currencies, branches, templates, numbering)',
        default: false,
      },
    ],
  },
  {
    subject: 'Report',
    label: 'Reports',
    abilities: [
      { key: 'balance_sheet', label: 'Balance sheet report', default: false },
      { key: 'profit_loss_sheet', label: 'Profit and loss', default: false },
    ],
  },
];

const seedRoles = (): TeamRole[] => [
  {
    id: 1,
    slug: 'admin',
    name: 'Admin',
    description: 'Full access to everything in the company.',
    predefined: true,
    permissions: [],
  },
  {
    id: 2,
    slug: 'staff',
    name: 'Staff',
    description: 'Day-to-day work; no company settings.',
    predefined: true,
    permissions: [],
  },
  {
    id: 4,
    slug: 'accountant',
    name: 'Accountant',
    description: 'Works in every accounting module and can change the closing date.',
    predefined: true,
    permissions: [],
  },
  {
    id: 5,
    slug: 'read-only',
    name: 'Read-only',
    description: 'Sees everything, including reports. Cannot change anything.',
    predefined: true,
    permissions: [],
  },
  {
    id: 3,
    slug: 'bookkeeper',
    name: 'Bookkeeper',
    description: 'Invoices and customers.',
    predefined: false,
    permissions: [
      { id: 31, subject: 'SaleInvoice', ability: 'View', value: true },
      { id: 32, subject: 'SaleInvoice', ability: 'Create', value: true },
      { id: 33, subject: 'Customer', ability: 'View', value: true },
    ],
  },
];

const user = (
  id: number,
  firstName: string,
  lastName: string,
  email: string,
  role: TeamRole,
  status: TeamUser['status'],
  isOwner = false,
): TeamUser => ({
  id,
  systemUserId: isInvitePending(status) ? null : id,
  firstName,
  lastName,
  fullName: `${firstName} ${lastName}`.trim(),
  email,
  roleId: role.id,
  roleName: role.name,
  roleSlug: role.slug,
  status,
  isOwner,
  invitedAt: '2026-11-02T10:00:00.000Z',
});

let roles = seedRoles();
let me: CurrentUser = { id: 1, ...CURRENT_USER };
const seedUsers = (): TeamUser[] => [
  user(1, me.firstName, me.lastName, me.email, roles[0]!, 'active', true),
  user(2, 'Jordan', 'Pike', 'jordan.pike@example.com', roles[2]!, 'active'),
  user(3, 'Casey', 'Lund', 'casey.lund@example.com', roles[1]!, 'inactive'),
  user(4, '', '', 'new.helper@example.com', roles[1]!, 'invited'),
  user(5, '', '', 'old.invite@example.com', roles[1]!, 'invite-expired'),
];
let users = seedUsers();
let nextId = 10;

const findUser = (id: number) => users.find((u) => u.id === id);

export const mockMembers: MembersSource = {
  currentUser: () => latency(me),
  listUsers: () => latency(users),
  getUser: (id) => {
    const u = findUser(id);
    return u ? latency(u) : refuse('USER_NOT_FOUND', 'This user no longer exists. Refresh the list.', 404);
  },
  editUser: (id, input) => {
    const u = findUser(id);
    if (!u) return refuse('USER_NOT_FOUND', 'This user no longer exists. Refresh the list.', 404);
    const role = roles.find((r) => r.id === input.roleId);
    if (!role) return refuse('ROLE_NOT_FOUND', 'That role no longer exists.', 404);
    if (u.isOwner && role.slug !== 'admin')
      return refuse('OWNER_MUST_STAY_ADMIN', 'The company owner is always an Admin.');
    Object.assign(u, {
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      fullName: `${input.firstName} ${input.lastName}`.trim(),
      roleId: role.id,
      roleName: role.name,
      roleSlug: role.slug,
    });
    if (u.systemUserId === me.id) me = { ...me, firstName: u.firstName, lastName: u.lastName };
    return latency(undefined);
  },
  deleteUser: (id) => {
    const u = findUser(id);
    if (!u) return refuse('USER_NOT_FOUND', 'This user no longer exists. Refresh the list.', 404);
    if (u.systemUserId === me.id) return refuse('CANNOT_DELETE_SELF', 'You can’t delete yourself.');
    if (u.isOwner) return refuse('OWNER_CANNOT_BE_REMOVED', 'The company owner can’t be deleted.');
    users = users.filter((x) => x.id !== id);
    return latency(undefined);
  },
  activateUser: (id) => {
    const u = findUser(id);
    if (u) u.status = 'active';
    return latency(undefined);
  },
  inactivateUser: (id) => {
    const u = findUser(id);
    if (u?.isOwner) return refuse('OWNER_CANNOT_BE_REMOVED', 'The company owner can’t be made inactive.');
    if (u) u.status = 'inactive';
    return latency(undefined);
  },
  inviteUser: (input) => {
    const email = input.email.trim().toLowerCase();
    if (users.some((u) => u.email.toLowerCase() === email))
      return refuse('EMAIL_EXISTS', 'Someone with this email is already a user or has an invitation.');
    const role = roles.find((r) => r.id === input.roleId) ?? roles[1]!;
    users = [...users, user(nextId++, '', '', input.email.trim(), role, 'invited')];
    return latency(undefined);
  },
  resendInvite: (id) => {
    const u = findUser(id);
    // An expired invitation can be sent again at once; a fresh one can't.
    if (u?.status !== 'invite-expired')
      return refuse(
        'USER_RECENTLY_INVITED',
        'The invitation was sent a moment ago. Wait a few minutes, then send it again.',
      );
    u.status = 'invited';
    return latency(undefined);
  },
  listRoles: () => latency(roles),
  getRole: (id) => {
    const r = roles.find((x) => x.id === id);
    return r ? latency(r) : refuse('ROLE_NOT_FOUND', 'That role no longer exists.', 404);
  },
  permissionsSchema: () => latency(SCHEMA),
  createRole: (input) => {
    const id = nextId++;
    roles = [
      ...roles,
      {
        id,
        slug: input.name.trim().toLowerCase().replace(/\s+/g, '-'),
        name: input.name.trim(),
        description: input.description.trim(),
        predefined: false,
        permissions: input.permissions.map((p, i) => ({
          id: id * 100 + i,
          subject: p.subject,
          ability: p.ability,
          value: p.value,
        })),
      },
    ];
    return latency({ id });
  },
  editRole: (id, input) => {
    const r = roles.find((x) => x.id === id);
    if (!r) return refuse('ROLE_NOT_FOUND', 'That role no longer exists.', 404);
    if (r.predefined) return refuse('ROLE_PREFINED', 'Built-in roles can’t be changed.');
    Object.assign(r, {
      name: input.name.trim(),
      description: input.description.trim(),
      permissions: input.permissions.map((p, i) => ({
        id: p.permissionId ?? id * 100 + i,
        subject: p.subject,
        ability: p.ability,
        value: p.value,
      })),
    });
    users.filter((u) => u.roleId === id).forEach((u) => (u.roleName = r.name));
    return latency({ id });
  },
  deleteRole: (id) => {
    const r = roles.find((x) => x.id === id);
    if (!r) return refuse('ROLE_NOT_FOUND', 'That role no longer exists.', 404);
    if (r.predefined) return refuse('ROLE_PREFINED', 'Built-in roles can’t be changed.');
    if (users.some((u) => u.roleId === id))
      return refuse('CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS', 'Move this role’s users to another role first.');
    roles = roles.filter((x) => x.id !== id);
    return latency(undefined);
  },
  changePassword: () =>
    refuse('SAMPLE_DATA', 'You are exploring sample data. Sign in with an account to change a password.'),
};

/** Tests: start from the seed again. */
export function resetMockMembers(): void {
  roles = seedRoles();
  me = { id: 1, ...CURRENT_USER };
  users = seedUsers();
  nextId = 10;
}
