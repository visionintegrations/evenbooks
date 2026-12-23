import { afterEach, describe, expect, it } from 'vitest';
import { openInvitedCompany, rememberInvitedCompany } from './invited-company';
import { inviteReturnPath, returnPath } from './return-path';
import { setSession, type Session } from './session';

const person = (userId: number, email: string): Session => ({
  mode: 'api',
  token: 't',
  organizationId: 'org-own',
  tenantId: 1,
  userId,
  email,
});
const INVITE = '/auth/invite/abc-123/accept';

describe('returnPath', () => {
  afterEach(() => {
    setSession(null);
    sessionStorage.clear();
  });

  it('returns another person to an invitation, but to no other page', () => {
    setSession(person(1, 'a@example.test'));
    setSession(null);
    const other = person(2, 'b@example.test');
    expect(returnPath(INVITE, other)).toBe(INVITE);
    expect(returnPath('/invoices', other)).toBe('/dashboard');
    expect(returnPath(`${INVITE}/more`, other)).toBe('/dashboard');
    expect(returnPath('/invoices', person(1, 'a@example.test'))).toBe('/invoices');
  });

  it('allows only invitation pages of this site', () => {
    for (const bad of [
      `https://evil.example${INVITE}`,
      `//evil.example${INVITE}`,
      `/\\evil.example${INVITE}`,
      `${INVITE}/../../../invoices`,
      '/auth/invite//accept',
    ]) {
      expect(inviteReturnPath(bad)).toBeNull();
    }
  });
});

describe('openInvitedCompany', () => {
  afterEach(() => sessionStorage.clear());

  it('opens the joined company once, for the invited person only', () => {
    rememberInvitedCompany('org-new', 'A@example.test');
    expect(openInvitedCompany(person(2, 'b@example.test')).organizationId).toBe('org-own');
    expect(openInvitedCompany(person(1, 'a@example.test'))).toEqual({
      mode: 'api',
      token: 't',
      organizationId: 'org-new',
      userId: 1,
      email: 'a@example.test',
    });
    expect(openInvitedCompany(person(1, 'a@example.test')).organizationId).toBe('org-own');
  });

  it('forgets after a while', () => {
    rememberInvitedCompany('org-new', 'a@example.test', 0);
    expect(openInvitedCompany(person(1, 'a@example.test'), 60 * 60 * 1000).organizationId).toBe('org-own');
  });
});
