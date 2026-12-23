import { emailChanged, emailProven, isSameEmail } from './emailProof';

describe('email proof', () => {
  it('a proven email needs no confirmation any more', () => {
    expect(emailProven()).toEqual({
      emailProvenAt: expect.any(Date),
      verified: true,
      verifyToken: '',
    });
  });

  it('a new email has no proof, and replaces only a token in use', () => {
    expect(emailChanged({ verifyToken: '' })).toEqual({ emailProvenAt: null });
    const { verifyToken } = emailChanged({ verifyToken: 'old' });
    expect(verifyToken).toMatch(/^[0-9a-f]{128}$/);
  });

  it('compares mailboxes without regard to case only', () => {
    expect(isSameEmail('Ann@Example.com', 'ann@example.com')).toBe(true);
    expect(isSameEmail('ann@example.com', 'ánn@example.com')).toBe(false);
    expect(isSameEmail('ann@example.com', 'ann@example.com ')).toBe(false);
    expect(isSameEmail('', '')).toBe(false);
    expect(isSameEmail(null, undefined)).toBe(false);
  });
});
