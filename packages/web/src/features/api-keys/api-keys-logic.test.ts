import { describe, expect, it } from 'vitest';
import { HOW_KEYS_WORK, keyDate, keyLabel } from './api-keys-logic';

describe('API keys wording', () => {
  it('labels a key by name, then by its masked prefix', () => {
    expect(keyLabel({ name: ' Sync ', token: 'bc_1...' })).toBe('Sync');
    expect(keyLabel({ name: '', token: 'bc_1...' })).toBe('bc_1...');
    expect(keyLabel({ name: '', token: '' })).toBe('Unnamed key');
  });

  it('formats dates and falls back when missing', () => {
    expect(keyDate(null, 'Never')).toBe('Never');
    expect(keyDate('nope', '—')).toBe('—');
    expect(keyDate('2026-12-01T10:00:00.000Z', '—')).toMatch(/2026/);
  });

  it('never suggests scopes or limited permissions', () => {
    const text = HOW_KEYS_WORK.join(' ').toLowerCase();
    expect(text).not.toMatch(/\bscope|read-only|read only|choose (what|which)/);
    expect(text).toMatch(/acts as the person who created it/);
    expect(text).toMatch(/inactive or removed/);
    expect(text).toMatch(/can’t be limited/);
  });
});
