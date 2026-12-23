/** System admin: the people of the installation, across companies (docs/evenbooks/SYSTEM_ADMIN.md). */
import { request } from './http';
import type { SystemCompanyState } from './system-admin';

export interface PersonCompany {
  id: number;
  name: string | null;
  state: SystemCompanyState | 'suspended';
  isOwner: boolean;
  role: { id: number; name: string } | null;
  /** `unknown`: the company has no user for them, or can't be read. */
  memberState: 'active' | 'inactive' | 'unknown';
}

export interface Person {
  id: number;
  firstName: string | null;
  lastName: string | null;
  email: string;
  emailConfirmed: boolean;
  active: boolean;
  defaultCompanyId: number | null;
  companies: PersonCompany[];
}

export interface CompanyRole {
  id: number;
  name: string;
  isAdmin: boolean;
}

export async function listPeople(): Promise<Person[]> {
  const raw = await request<{ people?: Person[] }>('GET', '/api/ob/system/people');
  return raw?.people ?? [];
}

export async function listCompanyRoles(companyId: number): Promise<CompanyRole[]> {
  const raw = await request<{ roles?: CompanyRole[] }>('GET', '/api/ob/system/companies/{id}/roles', {
    path: { id: companyId },
  });
  return raw?.roles ?? [];
}

const reasonOf = (reason: string) => (reason.trim() ? { reason: reason.trim() } : {});

export const addToCompany = (
  personId: number,
  input: { companyId: number; roleId: number; acceptUnconfirmedEmail: boolean },
  reason: string,
) =>
  request('POST', '/api/ob/system/people/{id}/companies', {
    path: { id: personId },
    body: {
      company_id: input.companyId,
      role_id: input.roleId,
      ...(input.acceptUnconfirmedEmail ? { accept_unconfirmed_email: true } : {}),
      ...reasonOf(reason),
    },
  });

export const changeRole = (personId: number, companyId: number, roleId: number, reason: string) =>
  request('PUT', '/api/ob/system/people/{id}/companies/{companyId}', {
    path: { id: personId, companyId },
    body: { role_id: roleId, ...reasonOf(reason) },
  });

export const removeFromCompany = (personId: number, companyId: number, confirm: string, reason: string) =>
  request('PUT', '/api/ob/system/people/{id}/companies/{companyId}/remove', {
    path: { id: personId, companyId },
    body: { confirm, ...reasonOf(reason) },
  });

export const deactivatePerson = (personId: number, confirm: string, reason: string) =>
  request('PUT', '/api/ob/system/people/{id}/deactivate', {
    path: { id: personId },
    body: { confirm, ...reasonOf(reason) },
  });

export const activatePerson = (personId: number, reason: string) =>
  request('PUT', '/api/ob/system/people/{id}/activate', {
    path: { id: personId },
    body: reasonOf(reason),
  });

export const setDefaultCompany = (personId: number, companyId: number | null, reason: string) =>
  request('PUT', '/api/ob/system/people/{id}/default-company', {
    path: { id: personId },
    body: { company_id: companyId, ...reasonOf(reason) },
  });
