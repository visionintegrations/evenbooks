import { describe, expect, it } from 'vitest';
import { draftError, parseAddresses, statementDraft } from './send-logic';

const draft = (over = {}) => ({
  to: ['a@b.io'],
  cc: [],
  subject: 'Hi',
  message: '',
  attachPdf: true,
  ...over,
});

describe('send logic', () => {
  it('splits addresses on commas, semicolons and spaces, de-duplicating', () => {
    expect(parseAddresses(' a@b.io, A@B.io;c@d.io  e@f.io ,')).toEqual(['a@b.io', 'c@d.io', 'e@f.io']);
    expect(parseAddresses('')).toEqual([]);
  });

  it('needs a To address unless the dialog sends per recipient', () => {
    expect(draftError(draft({ to: [] }))).toMatch(/at least one email/);
    expect(draftError(draft({ to: [] }), { requireTo: false })).toBeNull();
  });

  it('names the invalid addresses', () => {
    expect(draftError(draft({ cc: ['nope'] }))).toBe('Check this address: nope');
    expect(draftError(draft({ to: ['x', 'y@'] }))).toBe('Check these addresses: x, y@');
  });

  it('needs a subject and caps the address count', () => {
    expect(draftError(draft({ subject: '  ' }))).toBe('Enter a subject.');
    const many = Array.from({ length: 51 }, (_, i) => `u${i}@b.io`);
    expect(draftError(draft({ to: many }))).toMatch(/at most 50/);
    expect(draftError(draft())).toBeNull();
  });

  it('builds statement defaults', () => {
    expect(statementDraft('', null, '2026-12-31')).toMatchObject({
      to: [],
      subject: 'Statement as of 2026-12-31',
      attachPdf: true,
    });
    expect(statementDraft('a@b.io', 'Acme', '2026-12-31').subject).toBe(
      'Statement from Acme as of 2026-12-31',
    );
  });
});
