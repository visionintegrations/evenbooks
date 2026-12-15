/** My profile rules (design/m8-p5-users-profile.md "My profile"): name and password checks before the engine's. */

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export interface PasswordForm {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export type PasswordErrors = Partial<Record<keyof PasswordForm, string>>;

export function validatePasswordForm(f: PasswordForm): PasswordErrors {
  const e: PasswordErrors = {};
  if (!f.currentPassword) e.currentPassword = 'Enter your current password.';
  if (f.newPassword.length < PASSWORD_MIN) e.newPassword = `Use at least ${PASSWORD_MIN} characters.`;
  else if (f.newPassword.length > PASSWORD_MAX) e.newPassword = `Use at most ${PASSWORD_MAX} characters.`;
  else if (f.currentPassword && f.newPassword === f.currentPassword)
    e.newPassword = 'Pick a new password that is different from your current one.';
  if (!e.newPassword && f.confirmPassword !== f.newPassword)
    e.confirmPassword = 'The two new passwords don’t match.';
  return e;
}

export interface NameErrors {
  firstName?: string;
  lastName?: string;
}

export function validateName(firstName: string, lastName: string): NameErrors {
  const e: NameErrors = {};
  if (!firstName.trim()) e.firstName = 'Enter a first name.';
  if (!lastName.trim()) e.lastName = 'Enter a last name.';
  return e;
}

/** Shown on the sign-in page when the new token couldn't be stored after a password change. */
export const PASSWORD_CHANGED_SIGN_IN = 'Password changed. Sign in with your new password.';
