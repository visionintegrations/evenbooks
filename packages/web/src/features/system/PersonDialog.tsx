/** The confirmations of the People section. Each takes an optional reason, kept in the record of changes. */
import { useState, type ReactNode } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { listSystemCompanies } from '@/data/engine/system-admin';
import {
  activatePerson,
  addToCompany,
  changeRole,
  deactivatePerson,
  listCompanyRoles,
  removeFromCompany,
  setDefaultCompany,
  type Person,
  type PersonCompany,
} from '@/data/engine/system-people';
import { ActionDialog } from './ActionDialog';
import {
  addOptions,
  defaultOptions,
  isOnlyAdmin,
  peopleErrorMessage,
  personCompanyName,
  personName,
} from './people-logic';
import { REASON_MAX, hasCode } from './system-logic';

export type PersonAction =
  | { kind: 'add'; personId: number; companyId?: number }
  /** The company as it was when the button was pressed: a half-done removal takes it off the list. */
  | { kind: 'role' | 'remove'; personId: number; company: PersonCompany }
  | { kind: 'deactivate' | 'activate' | 'default'; personId: number };

interface DialogProps {
  person: Person;
  people: Person[];
  onClose: () => void;
}

const fresh = { retry: false, staleTime: 0, refetchOnWindowFocus: false } as const;
const rolesQ = (companyId: number) => ({
  queryKey: ['system', 'roles', companyId],
  queryFn: () => listCompanyRoles(companyId),
  ...fresh,
});

/**
 * Runs one change. Either way the list is read again, so the page shows what is true now. After a success the
 * dialog stays until the list is in, so focus returns to a button that is still there.
 */
function useChange(
  run: () => Promise<unknown>,
  done: () => void,
  failed?: (e: unknown, reloaded: Promise<unknown>) => unknown,
) {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['system', 'companies'] });
    return client.invalidateQueries({ queryKey: ['system', 'people'] });
  };
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await refresh();
      done();
    },
    onError: (e) => {
      // Read first: an optional call would skip its arguments when there is no handler.
      const reloaded = refresh();
      return failed?.(e, reloaded);
    },
  });
}

function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <Label htmlFor="person-reason">Reason (optional, kept in the record of changes)</Label>
      <Input
        id="person-reason"
        value={value}
        maxLength={REASON_MAX}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function EmailConfirmField({
  email,
  value,
  onChange,
}: {
  email: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <Label htmlFor="person-confirm">
        Type their email to confirm: <strong className="break-all">{email}</strong>
      </Label>
      <Input
        id="person-confirm"
        value={value}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm">{children}</p>
);

export function AddDialog({
  person,
  onClose,
  companyId,
  onAdded,
}: DialogProps & { companyId?: number; onAdded: (companyId: number) => void }) {
  const companies = useQuery({
    queryKey: ['system', 'companies'],
    queryFn: listSystemCompanies,
    ...fresh,
  });
  const existing = person.companies.find((c) => c.id === companyId);
  const [chosen, setChosen] = useState(companyId ?? 0);
  const [role, setRole] = useState(existing?.role?.id ?? 0);
  const [anyway, setAnyway] = useState(false);
  const [reason, setReason] = useState('');
  const roles = useQuery({ ...rolesQ(chosen), enabled: chosen > 0 });
  const options = addOptions(person, companies.data ?? []);
  const member = person.companies.some((c) => c.id === chosen);
  const roleId = roles.data?.some((r) => r.id === role) ? role : 0;
  const m = useChange(
    () => addToCompany(person.id, { companyId: chosen, roleId, acceptUnconfirmedEmail: anyway }, reason),
    () => {
      onAdded(chosen);
      onClose();
    },
  );
  // Somebody already in the company needs no confirmed email to get access back.
  const askAnyway = hasCode(m.error, 'EMAIL_NOT_CONFIRMED') || (!person.emailConfirmed && !member);
  const name = personName(person);
  return (
    <ActionDialog
      title={existing ? `Give ${name} access again?` : `Add ${name} to a company`}
      description={
        existing
          ? `Turns their access to ${personCompanyName(existing)} back on.`
          : 'They can open the company at their next sign-in, or from the company switcher.'
      }
      error={
        m.isError
          ? peopleErrorMessage(m.error)
          : companies.isError
            ? peopleErrorMessage(companies.error, 'read')
            : roles.isError
              ? peopleErrorMessage(roles.error, 'read')
              : null
      }
      confirmLabel={existing ? 'Give access' : 'Add to company'}
      pending={m.isPending}
      canSubmit={chosen > 0 && roleId > 0 && (!askAnyway || anyway)}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      {existing ? null : (
        <div>
          <Label htmlFor="person-company">Company</Label>
          <Select
            id="person-company"
            value={chosen || ''}
            onChange={(e) => {
              setChosen(Number(e.target.value));
              setRole(0);
              m.reset();
            }}
          >
            <option value="">
              {companies.isPending
                ? 'Loading…'
                : options.length
                  ? 'Choose a company'
                  : 'There is no company left to add'}
            </option>
            {options.map((o) => (
              <option key={o.id} value={o.id} disabled={o.blocked !== null}>
                {o.name}
                {o.blocked ? ` (${o.blocked})` : ''}
              </option>
            ))}
          </Select>
        </div>
      )}
      <div>
        <Label htmlFor="person-role">Role</Label>
        <Select
          id="person-role"
          value={roleId || ''}
          disabled={!roles.data}
          onChange={(e) => setRole(Number(e.target.value))}
        >
          <option value="">
            {chosen === 0 ? 'Choose a company first' : roles.isFetching ? 'Loading…' : 'Choose a role'}
          </option>
          {roles.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </div>
      {askAnyway ? (
        <div className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm">
          <p>This person hasn’t confirmed their email, so it isn’t proven that the address is theirs.</p>
          <label className="mt-2 flex items-start gap-2 font-medium">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
            Add them anyway. I know this address belongs to them.
          </label>
        </div>
      ) : null}
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function RoleDialog({ person, people, company, onClose }: DialogProps & { company: PersonCompany }) {
  const [role, setRole] = useState(company.role?.id ?? 0);
  const [reason, setReason] = useState('');
  const roles = useQuery(rolesQ(company.id));
  const m = useChange(() => changeRole(person.id, company.id, role, reason), onClose);
  const losesLastAdmin =
    isOnlyAdmin(person, company.id, people, roles.data) && !roles.data?.find((r) => r.id === role)?.isAdmin;
  return (
    <ActionDialog
      title={`Change the role of ${personName(person)}`}
      description={`In ${personCompanyName(company)}.`}
      error={
        m.isError
          ? peopleErrorMessage(m.error)
          : roles.isError
            ? peopleErrorMessage(roles.error, 'read')
            : null
      }
      confirmLabel="Change role"
      pending={m.isPending}
      canSubmit={Boolean(roles.data) && role > 0 && role !== company.role?.id && !losesLastAdmin}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      <div>
        <Label htmlFor="person-role">Role</Label>
        <Select
          id="person-role"
          value={role || ''}
          disabled={!roles.data}
          onChange={(e) => setRole(Number(e.target.value))}
        >
          <option value="">{roles.isPending ? 'Loading…' : 'Choose a role'}</option>
          {roles.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </div>
      {losesLastAdmin ? (
        <Note>
          This is the only Admin of the company. Give someone else the Admin role there before changing this
          one.
        </Note>
      ) : null}
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function RemoveDialog({
  person,
  people,
  company,
  onClose,
  unfinished,
  onUnfinished,
  onDone,
  onAlreadyGone,
}: DialogProps & {
  company: PersonCompany;
  /** Access has ended, but the removal has to be repeated. */
  unfinished: boolean;
  onUnfinished: () => void;
  onDone: () => void;
  onAlreadyGone: () => void;
}) {
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const roles = useQuery(rolesQ(company.id));
  const finish = () => {
    onDone();
    onClose();
  };
  const m = useChange(
    () => removeFromCompany(person.id, company.id, confirm.trim(), reason),
    finish,
    (e, reloaded) => {
      if (hasCode(e, 'REMOVAL_NOT_FINISHED')) onUnfinished();
      // Somebody else finished it, or an earlier try did. Closed once the list is in, as after a success.
      if (hasCode(e, 'NOT_A_MEMBER'))
        return reloaded.then(() => {
          onAlreadyGone();
          finish();
        });
    },
  );
  const lastAdmin = !unfinished && isOnlyAdmin(person, company.id, people, roles.data);
  const where = personCompanyName(company);
  return (
    <ActionDialog
      title={`Remove ${personName(person)} from ${where}?`}
      description="They lose access to this company at once, and the API keys they made for it stop working. Their login stays, and so do the company’s records."
      error={
        m.isError
          ? peopleErrorMessage(m.error)
          : unfinished
            ? 'Their access has ended, but the company still lists them. Press “Finish removing” to complete the removal.'
            : null
      }
      confirmLabel={unfinished ? 'Finish removing' : 'Remove from company'}
      danger
      pending={m.isPending}
      canSubmit={confirm.trim() === person.email && !lastAdmin}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      {lastAdmin ? (
        <Note>
          This is the only Admin of {where}. Give someone else the Admin role there before removing this
          person.
        </Note>
      ) : null}
      <EmailConfirmField email={person.email} value={confirm} onChange={setConfirm} />
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function DeactivateDialog({ person, people, onClose }: DialogProps) {
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const m = useChange(() => deactivatePerson(person.id, confirm.trim(), reason), onClose);
  const checked = person.companies.filter((c) => c.memberState === 'active');
  const roles = useQueries({ queries: checked.map((c) => rolesQ(c.id)) });
  const onlyAdminOf = checked
    .filter((c, i) => isOnlyAdmin(person, c.id, people, roles[i]?.data))
    .map(personCompanyName);
  return (
    <ActionDialog
      title={`Deactivate the login of ${personName(person)}?`}
      description="They can’t sign in to any company, they are signed out everywhere and their API keys stop working. You can activate the login again, but the API keys don’t come back."
      error={m.isError ? peopleErrorMessage(m.error) : null}
      confirmLabel="Deactivate login"
      danger
      pending={m.isPending}
      canSubmit={confirm.trim() === person.email && onlyAdminOf.length === 0}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      {onlyAdminOf.length ? (
        <Note>
          This is the only Admin of {onlyAdminOf.join(', ')}. Give someone else the Admin role there before
          deactivating this login.
        </Note>
      ) : null}
      <EmailConfirmField email={person.email} value={confirm} onChange={setConfirm} />
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function ActivateDialog({ person, onClose }: DialogProps) {
  const [reason, setReason] = useState('');
  const m = useChange(() => activatePerson(person.id, reason), onClose);
  return (
    <ActionDialog
      title={`Activate the login of ${personName(person)}?`}
      description="They can sign in again. API keys that were stopped stay stopped."
      error={m.isError ? peopleErrorMessage(m.error) : null}
      confirmLabel="Activate login"
      pending={m.isPending}
      canSubmit
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function DefaultDialog({ person, onClose }: DialogProps) {
  const [chosen, setChosen] = useState(person.defaultCompanyId ?? 0);
  const [reason, setReason] = useState('');
  const usable = defaultOptions(person);
  const current = person.companies.find((c) => c.id === person.defaultCompanyId);
  // The present choice stays listed even when it can no longer be used, so it can be seen and cleared.
  const options = current && !usable.includes(current) ? [...usable, current] : usable;
  const m = useChange(() => setDefaultCompany(person.id, chosen || null, reason), onClose);
  return (
    <ActionDialog
      title={`Default company of ${personName(person)}`}
      description="The company that opens after they sign in."
      error={m.isError ? peopleErrorMessage(m.error) : null}
      confirmLabel="Save"
      pending={m.isPending}
      canSubmit={chosen !== (person.defaultCompanyId ?? 0)}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      <div>
        <Label htmlFor="person-default">Default company</Label>
        <Select id="person-default" value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
          <option value={0}>No default (chosen automatically)</option>
          {options.map((c) => (
            <option key={c.id} value={c.id} disabled={!usable.includes(c)}>
              {personCompanyName(c)}
              {usable.includes(c) ? '' : ' (can’t be used now)'}
            </option>
          ))}
        </Select>
      </div>
      {!person.active ? (
        <FormAlert>This login is deactivated, so a default can only be cleared.</FormAlert>
      ) : null}
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}
