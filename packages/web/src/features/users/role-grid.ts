/**
 * The role editor's permission grid (design/m8-p5-users-profile.md "Role editor"): schema + stored permissions →
 * grid state → request payload. Pure and tested.
 *
 * Save sends every checkbox, ticked or not, so the stored grid matches the screen, and each item carries the stored
 * permission id when there is one so the engine updates the row instead of adding a duplicate.
 */
import type { PermissionSubject, RoleInput, RolePermission, TeamRole } from '@/data/members/types';

/** subject → ability key → ticked. */
export type GridState = Record<string, Record<string, boolean>>;

const keyOf = (subject: string, ability: string) => `${subject}\u0000${ability}`;

function storedMap(permissions: RolePermission[]): Map<string, RolePermission> {
  const map = new Map<string, RolePermission>();
  for (const p of permissions) map.set(keyOf(p.subject, p.ability), p);
  return map;
}

/** A new role starts from each ability's default; an existing one from what is stored (missing = not ticked). */
export function buildGrid(schema: PermissionSubject[], role?: TeamRole | null): GridState {
  const stored = role ? storedMap(role.permissions) : null;
  const state: GridState = {};
  for (const row of schema) {
    state[row.subject] = {};
    for (const a of row.abilities) {
      state[row.subject]![a.key] = stored ? Boolean(stored.get(keyOf(row.subject, a.key))?.value) : a.default;
    }
  }
  return state;
}

export function toggle(state: GridState, subject: string, ability: string, on: boolean): GridState {
  return { ...state, [subject]: { ...state[subject], [ability]: on } };
}

/** "Full access" for a row: true when every ability is ticked, 'indeterminate' when some are. */
export function fullAccess(state: GridState, row: PermissionSubject): boolean | 'indeterminate' {
  const values = row.abilities.map((a) => Boolean(state[row.subject]?.[a.key]));
  if (values.length && values.every(Boolean)) return true;
  return values.some(Boolean) ? 'indeterminate' : false;
}

export function setFullAccess(state: GridState, row: PermissionSubject, on: boolean): GridState {
  return { ...state, [row.subject]: Object.fromEntries(row.abilities.map((a) => [a.key, on])) };
}

/** Rows whose subject or ability labels contain the search text. */
export function filterRows(schema: PermissionSubject[], search: string): PermissionSubject[] {
  const s = search.trim().toLowerCase();
  if (!s) return schema;
  return schema.filter(
    (r) => r.label.toLowerCase().includes(s) || r.abilities.some((a) => a.label.toLowerCase().includes(s)),
  );
}

export function toPayload(
  schema: PermissionSubject[],
  state: GridState,
  stored: RolePermission[] = [],
): RoleInput['permissions'] {
  const ids = storedMap(stored);
  return schema.flatMap((row) =>
    row.abilities.map((a) => {
      const id = ids.get(keyOf(row.subject, a.key))?.id;
      return {
        subject: row.subject,
        ability: a.key,
        value: Boolean(state[row.subject]?.[a.key]),
        ...(id !== null && id !== undefined ? { permissionId: id } : {}),
      };
    }),
  );
}

/** Built-in roles (Admin, Staff, Accountant, Read-only) can't be changed. */
export const isReadOnlyRole = (role: TeamRole | null | undefined) => Boolean(role?.predefined);

/** The engine grants Admin everything by its slug and ignores stored permissions. */
export const isFullAccessRole = (role: TeamRole | null | undefined) => role?.slug === 'admin';

export interface RoleFormErrors {
  name?: string;
}

export function validateRole(name: string): RoleFormErrors {
  if (!name.trim()) return { name: 'Enter a role name.' };
  if (name.trim().length > 255) return { name: 'Keep the role name under 255 characters.' };
  return {};
}
