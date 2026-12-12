import { describe, expect, it } from 'vitest';
import { safeRedirect } from './safe-redirect';

const ORIGIN = 'http://localhost:5180';

describe('safeRedirect', () => {
  it.each([
    '//evil.example',
    '/\\evil.example',
    '/.//evil.example',
    '/..//evil.example',
    '/a/..//evil.example',
    '/./\\evil.example',
    '/\t/evil.example',
    '\t//evil.example',
    'https://evil.example',
    'javascript:alert(1)',
    '',
    undefined,
    42,
  ])('rejects %j', (value) => expect(safeRedirect(value, ORIGIN)).toBe('/dashboard'));

  it('keeps a same-origin path with query and hash', () => {
    expect(safeRedirect('/invoices?x=1#y', ORIGIN)).toBe('/invoices?x=1#y');
  });

  it('normalises an absolute same-origin URL to a path', () => {
    expect(safeRedirect(`${ORIGIN}/customers`, ORIGIN)).toBe('/customers');
  });
});
