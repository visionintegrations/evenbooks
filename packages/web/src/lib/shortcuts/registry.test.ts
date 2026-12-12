import { describe, expect, it } from 'vitest';
import { matchShortcut, SHORTCUTS } from './registry';

const ev = (
  code: string,
  mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {},
  key = '',
) => ({
  ctrlKey: true,
  altKey: true,
  metaKey: false,
  code,
  key,
  ...mods,
});

describe('shortcut registry', () => {
  it('has unique ids', () => {
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('matches Ctrl+Alt+letter by physical key', () => {
    expect(matchShortcut(ev('KeyN'))?.id).toBe('open-new-menu');
    expect(matchShortcut(ev('KeyI'))?.id).toBe('new-invoice');
  });

  it('matches Ctrl+Alt+? on the slash key', () => {
    expect(matchShortcut(ev('Slash', {}, '?'))?.id).toBe('shortcuts');
  });

  it('requires both Ctrl and Alt and no Meta', () => {
    expect(matchShortcut(ev('KeyN', { altKey: false }))).toBeUndefined();
    expect(matchShortcut(ev('KeyN', { ctrlKey: false }))).toBeUndefined();
    expect(matchShortcut(ev('KeyN', { metaKey: true }))).toBeUndefined();
  });
});
