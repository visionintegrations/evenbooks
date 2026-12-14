/**
 * Users, roles and profile data seam (M8 P5b). `membersDs()` picks the sample-data mock or the engine at call time,
 * exactly like `ds()`.
 */
import { mockMembers } from '@/mocks/members';
import { engineMembers } from '../engine/members';
import { isSampleData } from '../source';
import type {
  ChangePasswordResult,
  CurrentUser,
  EditUserInput,
  InviteInput,
  PermissionSubject,
  RoleInput,
  TeamRole,
  TeamUser,
} from './types';

export interface MembersSource {
  currentUser(): Promise<CurrentUser>;
  listUsers(): Promise<TeamUser[]>;
  getUser(id: number): Promise<TeamUser>;
  editUser(id: number, input: EditUserInput): Promise<void>;
  /** Also cancels a pending invitation (the invited row is removed). */
  deleteUser(id: number): Promise<void>;
  activateUser(id: number): Promise<void>;
  inactivateUser(id: number): Promise<void>;
  inviteUser(input: InviteInput): Promise<void>;
  resendInvite(id: number): Promise<void>;
  listRoles(): Promise<TeamRole[]>;
  getRole(id: number): Promise<TeamRole>;
  permissionsSchema(): Promise<PermissionSubject[]>;
  createRole(input: RoleInput): Promise<{ id: number }>;
  editRole(id: number, input: RoleInput): Promise<{ id: number }>;
  deleteRole(id: number): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<ChangePasswordResult>;
}

export function membersDs(): MembersSource {
  return isSampleData() ? mockMembers : engineMembers;
}
