/** Invite a user and Edit user dialogs (design/m8-p5-users-profile.md "Users tab"). */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { memberKeys } from '@/data/members/queries';
import { membersDs } from '@/data/members/source';
import type { TeamRole, TeamUser } from '@/data/members/types';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { confirmDiscard, useSettingsDirty } from '@/features/settings/SettingsChrome';
import { FieldError } from './parts';
import { roleDescription } from './user-rules';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fieldErrors(err: unknown): Record<string, string> {
  return err instanceof ApiError ? err.fieldErrors : {};
}

export function InviteUserDialog({
  open,
  roles,
  onClose,
}: {
  open: boolean;
  roles: TeamRole[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const staff = roles.find((r) => r.slug === 'staff') ?? roles[0];
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState<number | undefined>(staff?.id);
  const [touched, setTouched] = useState(false);
  const chosenRole = roles.find((r) => r.id === (roleId ?? staff?.id));
  const save = useMutation({
    mutationFn: () => membersDs().inviteUser({ email, roleId: chosenRole!.id }),
    onSuccess: () => {
      toast(`Invitation sent to ${email.trim()}`);
      void queryClient.invalidateQueries({ queryKey: memberKeys.users });
      close();
    },
  });
  const dirty = open && (email.trim() !== '' || (roleId ?? staff?.id) !== staff?.id);
  useSettingsDirty(dirty);
  const dismiss = () => {
    if (confirmDiscard(dirty)) close();
  };
  const close = () => {
    setEmail('');
    setRoleId(staff?.id);
    setTouched(false);
    save.reset();
    onClose();
  };
  const emailError =
    touched && !EMAIL_RE.test(email.trim()) ? 'Enter an email address.' : fieldErrors(save.error).email;
  const other = save.error && !fieldErrors(save.error).email ? errorMessage(save.error) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? null : dismiss())}>
      <DialogContent
        title="Invite a user"
        description="They get an email with a link to join this company and choose their own name and password."
        className="w-[min(520px,92vw)]"
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!EMAIL_RE.test(email.trim()) || !chosenRole) return;
            save.mutate();
          }}
        >
          <div>
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              type="email"
              autoComplete="off"
              value={email}
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? 'invite-email-error' : undefined}
              onChange={(e) => setEmail(e.target.value)}
            />
            <FieldError id="invite-email-error">{emailError}</FieldError>
          </div>
          <div>
            <Label htmlFor="invite-role">Role</Label>
            <Select
              id="invite-role"
              value={chosenRole?.id ?? ''}
              onChange={(e) => setRoleId(Number(e.target.value))}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            {chosenRole && roleDescription(chosenRole) ? (
              <p className="mt-1 text-xs text-muted">{roleDescription(chosenRole)}</p>
            ) : null}
          </div>
          <p className="text-xs text-muted">
            The invitation link works for 24 hours. To change an invited person’s email or role later, cancel
            the invitation and send a new one.
          </p>
          {other ? <FormAlert>{other}</FormAlert> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={save.isPending || !chosenRole}>
              Send invitation
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditUserDialog({
  user,
  roles,
  roleLocked,
  onClose,
}: {
  user: TeamUser | null;
  roles: TeamRole[];
  roleLocked: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={user !== null} onOpenChange={(o) => (o ? null : onClose())}>
      {user ? (
        <DialogContent title="Edit user" className="w-[min(520px,92vw)]">
          <EditUserForm key={user.id} user={user} roles={roles} roleLocked={roleLocked} onClose={onClose} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function EditUserForm({
  user,
  roles,
  roleLocked,
  onClose,
}: {
  user: TeamUser;
  roles: TeamRole[];
  roleLocked: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [firstName, setFirstName] = useState(user.firstName);
  const [lastName, setLastName] = useState(user.lastName);
  const [roleId, setRoleId] = useState(user.roleId ?? roles[0]?.id ?? 0);
  const [touched, setTouched] = useState(false);
  const chosenRole = roles.find((r) => r.id === roleId);
  const save = useMutation({
    mutationFn: () => membersDs().editUser(user.id, { firstName, lastName, email: user.email, roleId }),
    onSuccess: () => {
      toast(`${`${firstName} ${lastName}`.trim()} saved`);
      void queryClient.invalidateQueries({ queryKey: memberKeys.users });
      onClose();
    },
  });
  const fe = fieldErrors(save.error);
  const firstError = touched && !firstName.trim() ? 'Enter a first name.' : fe.firstName;
  const lastError = touched && !lastName.trim() ? 'Enter a last name.' : fe.lastName;
  const shown = new Set([fe.firstName, fe.lastName, fe.roleId, fe.email].filter(Boolean));
  const other = save.error && !shown.has(errorMessage(save.error)) ? errorMessage(save.error) : null;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (!firstName.trim() || !lastName.trim()) return;
        save.mutate();
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="edit-first">First name</Label>
          <Input
            id="edit-first"
            value={firstName}
            aria-invalid={Boolean(firstError)}
            onChange={(e) => setFirstName(e.target.value)}
          />
          <FieldError id="edit-first-error">{firstError}</FieldError>
        </div>
        <div>
          <Label htmlFor="edit-last">Last name</Label>
          <Input
            id="edit-last"
            value={lastName}
            aria-invalid={Boolean(lastError)}
            onChange={(e) => setLastName(e.target.value)}
          />
          <FieldError id="edit-last-error">{lastError}</FieldError>
        </div>
      </div>
      <div>
        <Label htmlFor="edit-email">Email</Label>
        <Input id="edit-email" value={user.email} readOnly disabled />
        <p className="mt-1 text-xs text-muted">The email someone signs in with can’t be changed here.</p>
        <FieldError id="edit-email-error">{fe.email}</FieldError>
      </div>
      <div>
        <Label htmlFor="edit-role">Role</Label>
        <Select
          id="edit-role"
          value={roleId}
          disabled={roleLocked}
          onChange={(e) => setRoleId(Number(e.target.value))}
        >
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
        {!roleLocked && chosenRole && roleDescription(chosenRole) ? (
          <p className="mt-1 text-xs text-muted">{roleDescription(chosenRole)}</p>
        ) : null}
        {roleLocked ? (
          <p className="mt-1 text-xs text-muted">The company owner always keeps the Admin role.</p>
        ) : null}
        <FieldError id="edit-role-error">{fe.roleId}</FieldError>
      </div>
      {other ? <FormAlert>{other}</FormAlert> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
