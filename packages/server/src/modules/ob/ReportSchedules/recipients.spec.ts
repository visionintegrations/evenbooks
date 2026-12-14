import { checkRecipients, normalizeDomain, normalizeEmail } from './recipients';

const policy = (domains: string[] = []) => ({
  orgEmails: new Set(['owner@books.test', 'staff@books.test']),
  allowedDomains: domains,
});

describe('M7.4e recipient policy (Decision 2)', () => {
  it('org users are allowed; other addresses are refused by default', () => {
    const res = checkRecipients(
      ['Owner@Books.test', 'someone@elsewhere.test'],
      policy(),
    );
    expect(res.allowed).toEqual(['owner@books.test']);
    expect(res.rejected).toEqual([
      { email: 'someone@elsewhere.test', reason: 'not_allowed' },
    ]);
  });

  it('an allow-listed domain admits external addresses, exact domain only', () => {
    const res = checkRecipients(
      ['cpa@firm.test', 'x@mail.firm.test', 'y@firm.test.evil.test'],
      policy(['firm.test']),
    );
    expect(res.allowed).toEqual(['cpa@firm.test']);
    expect(res.rejected.map((r) => r.email)).toEqual([
      'x@mail.firm.test',
      'y@firm.test.evil.test',
    ]);
  });

  it('malformed or header-injection values are invalid, duplicates collapse', () => {
    const res = checkRecipients(
      [
        'staff@books.test',
        'STAFF@books.test',
        'a@b.test\r\nBcc: z@z.test',
        'a@b.test, c@d.test',
        'no-at-sign',
        42,
      ],
      policy(),
    );
    expect(res.allowed).toEqual(['staff@books.test']);
    expect(res.rejected.every((r) => r.reason === 'invalid')).toBe(true);
    expect(res.rejected).toHaveLength(4);
  });

  it('normalises emails and domains', () => {
    expect(normalizeEmail('  A@B.Test ')).toBe('a@b.test');
    expect(normalizeEmail('a@localhost')).toBeNull();
    expect(normalizeDomain('@Firm.Test')).toBe('firm.test');
    expect(normalizeDomain('*.firm.test')).toBeNull();
    expect(normalizeDomain('firm')).toBeNull();
  });

  it('local part is a plain dot-atom: no routing characters, no stray dots', () => {
    for (const ok of [
      'first.last@b.test',
      "o'neil+tag@b.test",
      'a_b-c@b.test',
    ]) {
      expect(normalizeEmail(ok)).toBe(ok);
    }
    for (const bad of [
      'a%b@c.test',
      'a!b@c.test',
      'a/b@c.test',
      '.a@b.test',
      'a.@b.test',
      'a..b@b.test',
      `${'x'.repeat(65)}@b.test`,
    ]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
});
