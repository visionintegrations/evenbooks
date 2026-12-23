/** The People section of the system page: search, what can't work (and why) and what each refusal means. */
import type { SystemCompany } from '@/data/engine/system-admin';
import type { CompanyRole, Person, PersonCompany } from '@/data/engine/system-people';
import { ApiError } from '@/lib/api/errors';
import { adminErrorMessage } from './system-logic';

export const personName = (p: Pick<Person, 'firstName' | 'lastName' | 'email'>): string =>
  `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() || p.email;

export const personCompanyName = (c: { name: string | null }): string => c.name ?? 'Unnamed company';

export function filterPeople(people: Person[], search: string): Person[] {
  const needle = search.trim().toLowerCase();
  const kept = needle
    ? people.filter((p) => `${personName(p)} ${p.email}`.toLowerCase().includes(needle))
    : people;
  return [...kept].sort(
    (a, b) => personName(a).localeCompare(personName(b)) || a.email.localeCompare(b.email),
  );
}

export const isSelf = (p: Person, signedInAs: string | undefined): boolean =>
  Boolean(signedInAs) && p.email.toLowerCase() === signedInAs!.toLowerCase();

const notOpen = (state: PersonCompany['state']): string | null => {
  if (state === 'deleting') return 'This company is being deleted.';
  if (state === 'building' || state === 'not_set_up') return 'This company isn’t set up yet.';
  return null;
};

/** Why the role can't be changed, or null. */
export function roleBlocked(p: Person, c: PersonCompany, self: boolean): string | null {
  const closed = notOpen(c.state);
  if (closed) return closed;
  if (!p.active) return 'Activate the login first.';
  if (self) return 'You can’t change your own role.';
  if (c.isOwner) return 'The owner of a company is always an Admin.';
  if (c.memberState === 'unknown') return 'This company’s list of people can’t be checked right now.';
  return null;
}

/** Why the person can't be removed from the company, or null. A deactivated login can be. */
export function removeBlocked(c: PersonCompany, self: boolean): string | null {
  const closed = notOpen(c.state);
  if (closed) return closed;
  if (self) return 'You can’t remove yourself.';
  if (c.isOwner) return 'The owner of a company can’t be removed.';
  return null;
}

/** Why access can't be given (back) in a company the person already belongs to, or null. */
export function accessBlocked(p: Person, c: PersonCompany): string | null {
  const closed = notOpen(c.state);
  if (closed) return closed;
  if (!p.active) return 'Activate the login first.';
  if (c.state === 'suspended') return 'This company is suspended. Reactivate it first.';
  return null;
}

export const companyState = (c: SystemCompany): PersonCompany['state'] =>
  c.suspension && c.state !== 'deleting' ? 'suspended' : c.state;

export interface AddOption {
  id: number;
  name: string;
  /** Why it can't be chosen. */
  blocked: string | null;
}

const BLOCKED_SHORT: Partial<Record<PersonCompany['state'], string>> = {
  suspended: 'suspended',
  deleting: 'being deleted',
  building: 'being set up',
  not_set_up: 'not set up',
};

/** Every company the person has no access to yet. */
export function addOptions(p: Person, companies: SystemCompany[]): AddOption[] {
  const has = new Set(p.companies.filter((c) => c.memberState === 'active').map((c) => c.id));
  return companies
    .filter((c) => !has.has(c.id))
    .map((c) => ({
      id: c.id,
      name: personCompanyName(c),
      blocked: BLOCKED_SHORT[companyState(c)] ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The companies the person can start in: the same test the server makes. */
export const defaultOptions = (p: Person): PersonCompany[] =>
  p.active ? p.companies.filter((c) => c.state === 'active' && c.memberState === 'active') : [];

/**
 * Whether nobody else can administer the company: no other active login that is an active member of it with an
 * Admin role. False while the roles aren't known; the server checks again.
 */
export function isOnlyAdmin(
  person: Person,
  companyId: number,
  people: Person[],
  roles: CompanyRole[] | undefined,
): boolean {
  if (!roles) return false;
  const admin = new Set(roles.filter((r) => r.isAdmin).map((r) => r.id));
  const adminsHere = (p: Person) =>
    p.companies.some(
      (c) => c.id === companyId && c.memberState === 'active' && c.role !== null && admin.has(c.role.id),
    );
  return adminsHere(person) && !people.some((p) => p.id !== person.id && p.active && adminsHere(p));
}

/** Plain wording, with what to do, for every refusal of the people API. */
const PEOPLE_ERRORS: Record<string, string> = {
  PERSON_NOT_FOUND: 'That person no longer has a login. Close this and reload the page.',
  PERSON_INACTIVE: 'This login is deactivated. Activate it first, then try again.',
  PERSON_CHANGED:
    'This person’s companies changed while you were working. We reloaded the list: check it, then try again.',
  CONFIRMATION_MISMATCH: 'The email you typed doesn’t match. Type it exactly as shown.',
  CANNOT_DEACTIVATE_SELF: 'You can’t deactivate your own login. Ask another system administrator.',
  LAST_ADMIN_REQUIRED:
    'This person is the only Admin of a company. Give someone else the Admin role there first, then try again.',
  COMPANY_NOT_FOUND: 'That company no longer exists. Close this and reload the page.',
  COMPANY_NOT_READY: 'This company isn’t set up yet. Try again once it is.',
  COMPANY_BEING_DELETED: 'This company is being deleted, so its people can’t be changed.',
  COMPANY_NOT_READABLE: 'A company’s records can’t be reached right now. Wait a few minutes and try again.',
  COMPANY_SUSPENDED: 'This company is suspended. Reactivate it under Companies, then try again.',
  ROLE_NOT_FOUND: 'That role no longer exists. Close this, open it again and choose another role.',
  ALREADY_MEMBER: 'This person already belongs to that company. Use “Change role” instead.',
  NOT_A_MEMBER: 'This person is no longer in that company. Close this and reload the page.',
  EMAIL_NOT_CONFIRMED:
    'This person hasn’t confirmed their email yet. Ask them to confirm it, or tick the box below to add them anyway.',
  OWNER_CANNOT_BE_REMOVED: 'The owner of a company can’t be removed.',
  OWNER_MUST_STAY_ADMIN: 'The owner of a company is always an Admin, so the role can’t be changed.',
  CANNOT_DELETE_SELF: 'You can’t remove yourself. Ask another system administrator.',
  CANNOT_AUTHORIZED_USER_MUTATE_ROLE: 'You can’t change your own role. Ask another system administrator.',
  USER_HAS_ASSOCIATED_TRANSACTIONS:
    'This person can’t be removed: the company has credit notes or vendor credits linked to them. Deactivate the login instead to stop them signing in.',
  REMOVAL_NOT_FINISHED:
    'Their access has ended, but the company still lists them. Press “Finish removing” to complete the removal.',
  COMPANY_NOT_USABLE: 'This person can’t use that company right now. Choose another company.',
};

/** `read`: the request only loaded something. */
export function peopleErrorMessage(err: unknown, kind: 'write' | 'read' = 'write'): string {
  if (err instanceof ApiError) {
    for (const code of err.codes) if (PEOPLE_ERRORS[code]) return PEOPLE_ERRORS[code]!;
    // Without a code that says what happened (a failed commit, a gateway timeout), a change may have landed.
    if (err.status >= 500)
      return kind === 'read'
        ? 'Something went wrong and this couldn’t be loaded. Close this and try again.'
        : 'Something went wrong. The change may or may not have been saved. Reload the page and check before trying again.';
  }
  return adminErrorMessage(err);
}
