/**
 * My profile (M8 P5b, design/m8-p5-users-profile.md "My profile"): your name, the email you sign in with
 * (read-only), your password, and a link to Sign-in & security. Reached from the profile menu and Gear → Your account.
 */
import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, KeyRound, Mail, ShieldCheck, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { memberKeys, membersQ } from '@/data/members/queries';
import { membersDs } from '@/data/members/source';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { useSession } from '@/lib/auth/session';
import { FieldError } from '@/features/users/parts';
import { ChangePasswordForm } from './ChangePasswordForm';
import { validateName, type NameErrors } from './profile-logic';

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-lg border border-border bg-surface p-5">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold [&_svg]:size-4 [&_svg]:text-muted">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

export function ProfilePage() {
  const session = useSession();
  const me = useQuery(membersQ.me());
  return (
    <div className="mx-auto max-w-3xl space-y-5 px-6 py-6">
      <div>
        <h1 className="text-2xl font-semibold">My profile</h1>
        <p className="mt-1 text-sm text-muted">
          Your own details. Other people in the company see your name.
        </p>
      </div>
      {me.isPending ? <Loading /> : null}
      {me.isError ? <LoadError error={me.error} onRetry={() => void me.refetch()} /> : null}
      {me.data ? (
        <>
          <NameSection firstName={me.data.firstName} lastName={me.data.lastName} systemUserId={me.data.id} />
          <Section title="Email" icon={<Mail />}>
            <p className="text-sm font-medium" data-testid="profile-email">
              {me.data.email}
            </p>
            <p className="mt-1 text-sm text-muted">
              You sign in with this address. It can’t be changed here.
            </p>
          </Section>
          <Section title="Password" icon={<KeyRound />}>
            {session?.mode === 'api' ? (
              <ChangePasswordForm />
            ) : (
              <p className="text-sm text-muted">
                You are exploring sample data. Sign in with an account to change a password.
              </p>
            )}
          </Section>
        </>
      ) : null}
      <Link
        to="/account/security"
        className="flex items-center gap-3 rounded-lg border border-border bg-surface p-5 hover:bg-surface-hover"
      >
        <ShieldCheck className="size-5 text-muted" aria-hidden />
        <span className="flex-1">
          <span className="block font-semibold">Sign-in &amp; security</span>
          <span className="block text-sm text-muted">
            Two-step verification, passkeys and signing out of other devices
          </span>
        </span>
        <ChevronRight className="size-4 text-muted" aria-hidden />
      </Link>
    </div>
  );
}

function NameSection({
  firstName,
  lastName,
  systemUserId,
}: {
  firstName: string;
  lastName: string;
  systemUserId: number | null;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [first, setFirst] = useState(firstName);
  const [last, setLast] = useState(lastName);
  const [errors, setErrors] = useState<NameErrors>({});
  const save = useMutation({
    mutationFn: async () => {
      // The company's user row for this account; your own name is saved through it, role and email unchanged.
      const users = await queryClient.fetchQuery(membersQ.users());
      const own = users.find((u) => u.systemUserId === systemUserId);
      if (!own || own.roleId === null)
        throw new Error('We couldn’t find your user in this company. Reload the page.');
      await membersDs().editUser(own.id, {
        firstName: first,
        lastName: last,
        email: own.email,
        roleId: own.roleId,
      });
    },
    onSuccess: () => {
      toast('Name saved');
      setEditing(false);
      void queryClient.invalidateQueries({ queryKey: memberKeys.me });
      void queryClient.invalidateQueries({ queryKey: memberKeys.users });
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const firstError = errors.firstName ?? fe.firstName;
  const lastError = errors.lastName ?? fe.lastName;

  return (
    <Section title="Name" icon={<UserRound />}>
      {editing ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const v = validateName(first, last);
            setErrors(v);
            if (v.firstName || v.lastName) return;
            save.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="profile-first">First name</Label>
              <Input
                id="profile-first"
                value={first}
                autoComplete="given-name"
                aria-invalid={Boolean(firstError)}
                onChange={(e) => setFirst(e.target.value)}
              />
              <FieldError id="profile-first-error">{firstError}</FieldError>
            </div>
            <div>
              <Label htmlFor="profile-last">Last name</Label>
              <Input
                id="profile-last"
                value={last}
                autoComplete="family-name"
                aria-invalid={Boolean(lastError)}
                onChange={(e) => setLast(e.target.value)}
              />
              <FieldError id="profile-last-error">{lastError}</FieldError>
            </div>
          </div>
          {save.error && !fe.firstName && !fe.lastName ? (
            <FormAlert>{errorMessage(save.error)}</FormAlert>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={save.isPending}>
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setFirst(firstName);
                setLast(lastName);
                setErrors({});
                save.reset();
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium" data-testid="profile-name">
            {`${firstName} ${lastName}`.trim() || '—'}
          </p>
          <Button
            size="sm"
            onClick={() => {
              setFirst(firstName);
              setLast(lastName);
              setEditing(true);
            }}
          >
            Edit
          </Button>
        </div>
      )}
    </Section>
  );
}
