/**
 * Settings → Advanced → Security (M8b, design/m8-security-mfa.md §2.5 and §2.8), for company administrators:
 * require two-step verification for everyone, each member's two-step status with "Reset two-step", and recent
 * sign-in activity. Rules live in the engine (`/organization/two-factor`, `ob/Security`); this only shows them.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { useSession } from '@/lib/auth/session';
import { methodLabel } from '@/lib/auth/two-step';
import {
  getCompanyRequiresTwoStep,
  getTwoStepStatus,
  listMemberSecurity,
  listSecurityEvents,
  resetMemberTwoStep,
  setCompanyRequiresTwoStep,
  type MemberSecurity,
} from '@/lib/auth/two-step-api';
import { useCan } from '@/lib/permissions';
import { ReauthDialog } from '@/features/security/ReauthDialog';
import { SectionEditor, SettingRow, SettingsSection } from './SettingsSection';
import { securityEventLabel } from '@/features/users/member-events';
import { AppName } from '@/components/brand/AppName';

const keys = {
  required: ['security', 'company-required'] as const,
  members: ['security', 'members'] as const,
  events: (page: number) => ['security', 'events', page] as const,
  own: ['security', 'two-step-status'] as const,
};

const fullName = (m: MemberSecurity) => [m.firstName, m.lastName].filter(Boolean).join(' ') || m.email;

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—';

/** Event names → plain words (design §2.10). */
export const EVENT_LABELS: Record<string, string> = {
  signin_succeeded: 'Signed in',
  signin_failed: 'Sign-in failed',
  mfa_challenge_failed: 'Wrong two-step code',
  mfa_locked_out: 'Locked out after too many codes',
  mfa_enabled: 'Turned on two-step',
  mfa_disabled: 'Turned off two-step',
  mfa_reset_by_admin: 'Two-step reset by an administrator',
  recovery_code_used: 'Used a recovery code',
  password_reset_requested: 'Asked for a password reset',
  password_reset_completed: 'Reset their password',
  sessions_revoked: 'Signed out everywhere',
};

/** Members still without two-step: the people a "required" switch will send to setup. */
export function membersWithoutTwoStep(members: MemberSecurity[]): number {
  return members.filter((m) => !m.twoFactorEnabled).length;
}

export function SecuritySettingsSections() {
  const session = useSession();
  const can = useCan();
  if (session?.mode !== 'api') {
    return (
      <SettingsSection
        id="adv-security"
        title="Security"
        read={<SettingRow label="Require two-step verification">Off</SettingRow>}
        disabledNote="Sign in with an account to manage sign-in security."
      />
    );
  }
  // Administrators only (the engine checks `manage all` on every call too).
  if (!can('all', 'manage')) return null;
  return <AdminSecurity currentUserId={session.userId} />;
}

function AdminSecurity({ currentUserId }: { currentUserId?: number }) {
  const required = useQuery({ queryKey: keys.required, queryFn: getCompanyRequiresTwoStep });
  const members = useQuery({ queryKey: keys.members, queryFn: listMemberSecurity });
  const missing = members.data ? membersWithoutTwoStep(members.data) : null;
  return (
    <>
      <SettingsSection
        id="adv-security"
        title="Security"
        read={
          <>
            <SettingRow label="Require two-step verification">
              {required.isPending ? '' : required.data ? 'On for everyone' : 'Off'}
            </SettingRow>
            {missing !== null ? (
              <SettingRow label="Members without two-step">{String(missing)}</SettingRow>
            ) : null}
          </>
        }
        editor={
          required.data === undefined
            ? undefined
            : (close) => <RequireEditor value={required.data} missing={missing} close={close} />
        }
      />
      <section aria-label="Two-step by member" className="border-b border-border px-5 py-4">
        <h3 className="mb-2 text-sm font-semibold">Two-step by member</h3>
        {members.isPending ? <Loading /> : null}
        {members.isError ? <LoadError error={members.error} onRetry={() => void members.refetch()} /> : null}
        {members.data ? <MembersTable members={members.data} currentUserId={currentUserId} /> : null}
      </section>
      <SigninActivity />
    </>
  );
}

function RequireEditor({
  value,
  missing,
  close,
}: {
  value: boolean;
  missing: number | null;
  close: () => void;
}) {
  const queryClient = useQueryClient();
  const [on, setOn] = useState(value);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Security"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        await setCompanyRequiresTwoStep(on);
        await queryClient.invalidateQueries({ queryKey: ['security'] });
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={on}
          onCheckedChange={(v) => setOn(v === true)}
          aria-label="Require two-step verification for everyone"
        />
        Require two-step verification for everyone in this company
      </label>
      <p className="ml-6 text-xs text-muted">
        People without it are asked to set it up the next time they use <AppName />. Turn it on for your own
        account first.
        {on && missing ? ` ${missing} member${missing === 1 ? '' : 's'} will be asked to set it up.` : ''}
      </p>
    </SectionEditor>
  );
}

function MembersTable({ members, currentUserId }: { members: MemberSecurity[]; currentUserId?: number }) {
  const [target, setTarget] = useState<MemberSecurity | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();
  // The engine asks for the admin's own code too when the admin uses two-step.
  const own = useQuery({ queryKey: keys.own, queryFn: getTwoStepStatus });
  return (
    <>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-1.5 pr-3 font-medium">Name</th>
            <th className="py-1.5 pr-3 font-medium">Two-step</th>
            <th className="py-1.5 pr-3 font-medium">Recovery codes left</th>
            <th className="py-1.5 pr-3 font-medium">Last sign-in</th>
            <th className="py-1.5" />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {members.map((m) => (
            <tr key={m.userId} data-testid={`member-${m.email}`}>
              <td className="py-2 pr-3">
                <div className="font-medium">{fullName(m)}</div>
                <div className="text-xs text-muted">{m.email}</div>
              </td>
              <td className="py-2 pr-3">
                {m.twoFactorEnabled ? (
                  <Badge tone="positive" title={m.methods.map(methodLabel).join(', ')}>
                    On
                  </Badge>
                ) : (
                  <Badge>Not set up</Badge>
                )}
              </td>
              <td className="py-2 pr-3 tabular-nums">
                {m.twoFactorEnabled ? m.recoveryCodesRemaining : '—'}
              </td>
              <td className="py-2 pr-3">{when(m.lastSignInAt)}</td>
              <td className="py-2 text-right">
                {m.twoFactorEnabled && m.userId !== currentUserId ? (
                  <Button
                    size="sm"
                    onClick={() => setTarget(m)}
                    aria-label={`Reset two-step for ${fullName(m)}`}
                  >
                    Reset two-step
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ReauthDialog
        open={target !== null}
        onOpenChange={(open) => (open ? undefined : setTarget(null))}
        title={target ? `Reset two-step for ${fullName(target)}?` : 'Reset two-step'}
        description="Their authenticator app, passkeys and recovery codes stop working and they are signed out. If this company requires two-step, they set it up again at their next sign-in. Confirm with your own password."
        confirmLabel="Reset two-step"
        danger
        needsFactor={Boolean(own.data?.enabled)}
        onSubmit={async (password, factor) => {
          if (!target) return;
          await resetMemberTwoStep(target.userId, password, factor);
          toast(`Two-step verification was reset for ${fullName(target)}.`);
          setTarget(null);
          await queryClient.invalidateQueries({ queryKey: ['security'] });
        }}
      />
    </>
  );
}

function SigninActivity() {
  const [page, setPage] = useState(1);
  const members = useQuery({ queryKey: keys.members, queryFn: listMemberSecurity });
  const events = useQuery({ queryKey: keys.events(page), queryFn: () => listSecurityEvents(page, 20) });
  const nameOf = (id: number | null) => {
    if (id === null) return '—';
    const m = members.data?.find((x) => x.userId === id);
    return m ? fullName(m) : `User ${id}`;
  };
  const total = events.data?.pagination.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 20));
  return (
    <section aria-label="Sign-in activity" className="px-5 py-4">
      <h3 className="mb-2 text-sm font-semibold">Sign-in activity</h3>
      {events.isPending ? <Loading /> : null}
      {events.isError ? <LoadError error={events.error} onRetry={() => void events.refetch()} /> : null}
      {events.data ? (
        events.data.events.length === 0 ? (
          <p className="text-sm text-muted">No sign-in activity recorded yet.</p>
        ) : (
          <>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">When</th>
                  <th className="py-1.5 pr-3 font-medium">Who</th>
                  <th className="py-1.5 pr-3 font-medium">What happened</th>
                  <th className="py-1.5 font-medium">IP address</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {events.data.events.map((e) => (
                  <tr key={e.id}>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{when(e.createdAt)}</td>
                    <td className="py-1.5 pr-3">{nameOf(e.userId)}</td>
                    <td className="py-1.5 pr-3">
                      {securityEventLabel(e.event, EVENT_LABELS)}
                      {e.actorUserId && e.actorUserId !== e.userId ? (
                        <span className="text-muted"> (by {nameOf(e.actorUserId)})</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 font-mono text-xs">{e.ip ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pages > 1 ? (
              <div className="mt-2 flex items-center gap-2 text-sm">
                <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Newer
                </Button>
                <span className="text-muted">
                  Page {page} of {pages}
                </span>
                <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                  Older
                </Button>
              </div>
            ) : null}
          </>
        )
      ) : null}
    </section>
  );
}
