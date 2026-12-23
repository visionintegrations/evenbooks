/**
 * Plain-word labels for the security events P5a records for user, role and password changes
 * (design/m8-p5-users-profile.md "Audit events"). The company's sign-in activity list (Settings → Advanced →
 * Security) looks event names up in its own label map; merge these into it to name the new rows.
 */
export const MEMBER_EVENT_LABELS: Record<string, string> = {
  user_invited: 'Invited a user',
  user_added: 'Added a user',
  user_invite_resent: 'Sent an invitation again',
  user_invite_cancelled: 'Cancelled an invitation',
  user_role_changed: 'Changed a user’s role',
  user_deleted: 'Deleted a user',
  user_deactivated: 'Made a user inactive',
  user_activated: 'Made a user active',
  role_created: 'Created a role',
  role_edited: 'Changed a role',
  role_deleted: 'Deleted a role',
  password_changed: 'Changed their password',
};

/** A label for any security event name: these first, then `base` (the existing map), else the raw name. */
export function securityEventLabel(event: string, base: Record<string, string> = {}): string {
  return MEMBER_EVENT_LABELS[event] ?? base[event] ?? event;
}
