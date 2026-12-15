import { describe, expect, it } from 'vitest';
import { MEMBER_EVENT_LABELS, securityEventLabel } from '@/features/users/member-events';
import { EVENT_LABELS } from './SecuritySettingsSection';

describe('sign-in activity labels', () => {
  it('names member events and sign-in events', () => {
    expect(securityEventLabel('user_role_changed', EVENT_LABELS)).toBe('Changed a user’s role');
    expect(securityEventLabel('password_changed', EVENT_LABELS)).toBe('Changed their password');
    expect(securityEventLabel('mfa_enabled', EVENT_LABELS)).toBe('Turned on two-step');
  });

  it('labels every event the server records', () => {
    for (const name of [...Object.keys(EVENT_LABELS), ...Object.keys(MEMBER_EVENT_LABELS)]) {
      expect(securityEventLabel(name, EVENT_LABELS)).not.toBe(name);
    }
  });

  it('falls back to the raw name for unknown events', () => {
    expect(securityEventLabel('something_new', EVENT_LABELS)).toBe('something_new');
  });
});
