/**
 * New role / Edit role (design/m8-p5-users-profile.md "Role editor"): name, description and a permission grid built
 * from the engine's schema. Built-in roles (and every role, for a non-admin) open read-only.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Textarea } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { memberKeys, membersQ } from '@/data/members/queries';
import { membersDs } from '@/data/members/source';
import type { PermissionSubject, TeamRole } from '@/data/members/types';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { FieldError } from './parts';
import {
  buildGrid,
  filterRows,
  fullAccess,
  isFullAccessRole,
  isReadOnlyRole,
  setFullAccess,
  toPayload,
  toggle,
  validateRole,
  type GridState,
} from './role-grid';
import { useViewer } from './use-viewer';
import { useAllowLeave, useSettingsDirty } from '@/features/settings/SettingsChrome';

const BACK = { to: '/settings/users', search: { tab: 'roles' } } as const;

/** A role id from the URL: a positive whole number, `null` for a new role, or `'invalid'` for anything else. */
export function parseRoleId(raw: string | undefined): number | null | 'invalid' {
  if (raw === undefined || raw === '') return null;
  if (!/^\d+$/.test(raw)) return 'invalid';
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : 'invalid';
}

const isRoleMissing = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.codes.includes('ROLE_NOT_FOUND'));

function RoleNotFound() {
  return (
    <div className="mx-auto max-w-4xl space-y-3 px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Role not found</h1>
      <p className="text-sm text-muted">
        This role doesn’t exist or was deleted. Pick a role from the list instead.
      </p>
      <Link {...BACK} className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
        <ArrowLeft className="size-4" /> Back to roles
      </Link>
    </div>
  );
}

export function RoleEditorPage() {
  const params = useParams({ strict: false }) as { roleId?: string };
  const parsed = parseRoleId(params.roleId);
  const roleId = typeof parsed === 'number' ? parsed : null;
  const schema = useQuery(membersQ.schema());
  const role = useQuery({ ...membersQ.role(roleId ?? 0), enabled: roleId !== null });

  if (parsed === 'invalid') return <RoleNotFound />;
  if (role.isError && isRoleMissing(role.error)) return <RoleNotFound />;
  if (schema.isPending || (roleId !== null && role.isPending)) return <Loading />;
  if (schema.isError) return <LoadError error={schema.error} onRetry={() => void schema.refetch()} />;
  if (role.isError) return <LoadError error={role.error} onRetry={() => void role.refetch()} />;
  return <RoleForm key={roleId ?? 'new'} schema={schema.data} role={roleId !== null ? role.data! : null} />;
}

function RoleForm({ schema, role }: { schema: PermissionSubject[]; role: TeamRole | null }) {
  const navigate = useNavigate();
  const allowLeave = useAllowLeave();
  const queryClient = useQueryClient();
  const toast = useToast();
  const viewer = useViewer();
  const builtIn = isReadOnlyRole(role);
  const readOnly = builtIn || (!viewer.loading && !viewer.isAdmin);
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [grid, setGrid] = useState<GridState>(() => buildGrid(schema, role));
  const [search, setSearch] = useState('');
  const [touched, setTouched] = useState(false);
  const rows = useMemo(() => filterRows(schema, search), [schema, search]);

  const save = useMutation({
    mutationFn: () => {
      const input = { name, description, permissions: toPayload(schema, grid, role?.permissions) };
      return role ? membersDs().editRole(role.id, input) : membersDs().createRole(input);
    },
    onSuccess: () => {
      toast(`Role “${name.trim()}” saved`);
      void queryClient.invalidateQueries({ queryKey: memberKeys.roles });
      allowLeave();
      void navigate(BACK);
    },
  });
  const [initialGrid] = useState(() => JSON.stringify(grid));
  // Unsaved edits warn before Close, a nav link or the browser back button; a saved role leaves without a prompt.
  useSettingsDirty(
    !readOnly &&
      !save.isSuccess &&
      (name !== (role?.name ?? '') ||
        description !== (role?.description ?? '') ||
        JSON.stringify(grid) !== initialGrid),
  );
  const nameError =
    (touched ? validateRole(name).name : undefined) ??
    (save.error instanceof ApiError
      ? (save.error.fieldErrors.name ?? save.error.fieldErrors.roleName)
      : undefined);
  const title = role ? (readOnly ? role.name : 'Edit role') : 'New role';

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-6 py-5">
      <div>
        <Link {...BACK} className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="size-4" /> Roles
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{title}</h1>
      </div>
      {builtIn ? (
        <p role="note" className="rounded-md border border-border bg-surface-2 px-4 py-2.5 text-sm">
          This is a built-in role, so it can’t be changed. To pick permissions yourself, create a custom role.
        </p>
      ) : readOnly ? (
        <p role="note" className="rounded-md border border-border bg-surface-2 px-4 py-2.5 text-sm">
          Only an admin can create or change roles.
        </p>
      ) : null}
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (readOnly || validateRole(name).name) return;
          save.mutate();
        }}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="role-name">Role name</Label>
            <Input
              id="role-name"
              value={name}
              disabled={readOnly}
              aria-invalid={Boolean(nameError)}
              onChange={(e) => setName(e.target.value)}
            />
            <FieldError id="role-name-error">{nameError}</FieldError>
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="role-description">Description</Label>
            <Textarea
              id="role-description"
              value={description}
              disabled={readOnly}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>
        <section aria-label="Permissions" className="space-y-3">
          <h2 className="text-base font-semibold">Permissions</h2>
          {isFullAccessRole(role) ? (
            <p className="text-sm">Full access to everything. Admins can do anything in this company.</p>
          ) : (
            <>
              <div className="relative max-w-xs">
                <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-subtle" />
                <Input
                  aria-label="Find a permission"
                  placeholder="Find a permission"
                  className="pl-8"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="divide-y divide-border rounded-lg border border-border bg-surface">
                {rows.length === 0 ? (
                  <p className="px-4 py-3 text-sm text-muted">No permissions match.</p>
                ) : null}
                {rows.map((row) => {
                  const full = fullAccess(grid, row);
                  return (
                    <div
                      key={row.subject}
                      role="group"
                      aria-label={row.label}
                      className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-[200px_130px_1fr]"
                    >
                      <span className="text-sm font-medium">{row.label}</span>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={full}
                          disabled={readOnly}
                          aria-label={`${row.label}: Full access`}
                          onCheckedChange={(v) => setGrid(setFullAccess(grid, row, v === true))}
                        />
                        Full access
                      </label>
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                        {row.abilities.map((a) => (
                          <label key={a.key} className="flex items-center gap-2 text-sm">
                            <Checkbox
                              checked={Boolean(grid[row.subject]?.[a.key])}
                              disabled={readOnly}
                              aria-label={`${row.label}: ${a.label}`}
                              onCheckedChange={(v) => setGrid(toggle(grid, row.subject, a.key, v === true))}
                            />
                            {a.label}
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
        {save.error && !nameError ? <FormAlert>{errorMessage(save.error)}</FormAlert> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => void navigate(BACK)}>
            {readOnly ? 'Back' : 'Cancel'}
          </Button>
          {readOnly ? null : (
            <Button type="submit" variant="primary" disabled={save.isPending || viewer.loading}>
              Save role
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
