import { describe, expect, it } from 'vitest';
import { parseApiError } from '@/lib/api/errors';
import { securityEventLabel } from '@/features/users/member-events';
import { validateName, validatePasswordForm } from './profile-logic';

describe('password form', () => {
  const ok = {
    currentPassword: 'old-password-1',
    newPassword: 'new-password-2',
    confirmPassword: 'new-password-2',
  };

  it('accepts a valid change', () => {
    expect(validatePasswordForm(ok)).toEqual({});
  });

  it('needs the current password, 10 to 128 characters, a match and a change', () => {
    expect(validatePasswordForm({ ...ok, currentPassword: '' }).currentPassword).toBeDefined();
    expect(
      validatePasswordForm({ ...ok, newPassword: 'short', confirmPassword: 'short' }).newPassword,
    ).toMatch(/at least 10/);
    const long = 'x'.repeat(129);
    expect(validatePasswordForm({ ...ok, newPassword: long, confirmPassword: long }).newPassword).toMatch(
      /128/,
    );
    expect(validatePasswordForm({ ...ok, confirmPassword: 'other-password' }).confirmPassword).toMatch(
      /match/,
    );
    expect(
      validatePasswordForm({ ...ok, newPassword: ok.currentPassword, confirmPassword: ok.currentPassword })
        .newPassword,
    ).toMatch(/different/);
  });
});

describe('name form', () => {
  it('needs both names', () => {
    expect(validateName('', ' ')).toEqual({
      firstName: 'Enter a first name.',
      lastName: 'Enter a last name.',
    });
    expect(validateName('Robin', 'Ash')).toEqual({});
  });
});

describe('P5 error codes (our own wording)', () => {
  const codes: [string, string | undefined][] = [
    ['MEMBERS_ADMIN_REQUIRED', undefined],
    ['EMAIL_READ_ONLY', 'email'],
    ['LAST_ADMIN_REQUIRED', undefined],
    ['MEMBERS_ID_INVALID', undefined],
    ['ROLE_NOT_FOUND', undefined],
    ['CANNOT_DELETE_SELF', undefined],
    ['MEMBER_OUTRANKS_YOU', undefined],
    ['OWNER_CANNOT_BE_REMOVED', undefined],
    ['OWNER_MUST_STAY_ADMIN', 'roleId'],
    ['ROLE_PREFINED', undefined],
    ['CURRENT_PASSWORD_INVALID', 'currentPassword'],
    ['PASSWORD_UNCHANGED', 'newPassword'],
    ['PASSWORD_API_KEY_NOT_ALLOWED', undefined],
    ['USER_RECENTLY_INVITED', undefined],
    ['CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS', undefined],
    ['CANNOT_DELETE_LAST_USER', undefined],
    ['USER_HAS_ASSOCIATED_TRANSACTIONS', undefined],
    ['EMAIL_ALREADY_EXISTS', 'email'],
  ];

  it.each(codes)('%s has a message of its own (and a field where it belongs)', (code, field) => {
    const err = parseApiError(400, { errors: [{ type: code, message: 'engine text' }] });
    expect(err.codes).toEqual([code]);
    expect(err.message).not.toBe('engine text');
    expect(err.message.length).toBeGreaterThan(10);
    if (field) expect(err.fieldErrors[field]).toBe(err.message);
  });
});

describe('security event labels', () => {
  it('names the P5 events and falls back to the base map, then the raw name', () => {
    expect(securityEventLabel('user_invited')).toBe('Invited a user');
    expect(securityEventLabel('password_changed')).toBe('Changed their password');
    expect(securityEventLabel('signin_failed', { signin_failed: 'Sign-in failed' })).toBe('Sign-in failed');
    expect(securityEventLabel('something_else')).toBe('something_else');
  });
});
