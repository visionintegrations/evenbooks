/**
 * Keyboard shortcut registry (spec section 9).
 *
 * The registry is the single list the help dialog renders. A shortcut is "wired" when a component
 * registers a handler for its id with `useShortcutHandler`. Global shortcuts use Ctrl+Alt+letter, matched on
 * `event.code` so layouts where Ctrl+Alt produces a different character (AltGr) still work.
 */

export type ShortcutScope = 'global' | 'form' | 'date' | 'grid';

export interface ShortcutDef {
  id: string;
  /** Display keys, e.g. ['Ctrl', 'Alt', 'I']. */
  keys: string[];
  description: string;
  scope: ShortcutScope;
  /** For global Ctrl+Alt shortcuts: the KeyboardEvent.code to match. */
  code?: string;
  /** Evenbooks addition, not in QuickBooks Online. */
  evenbooks?: boolean;
}

const ctrlAlt = (
  letter: string,
  id: string,
  description: string,
  extra: Partial<ShortcutDef> = {},
): ShortcutDef => ({
  id,
  keys: ['Ctrl', 'Alt', letter],
  description,
  scope: 'global',
  code: letter === '?' ? 'Slash' : `Key${letter}`,
  ...extra,
});

export const SHORTCUTS: ShortcutDef[] = [
  ctrlAlt('N', 'open-new-menu', 'Open the + New menu', { evenbooks: true }),
  ctrlAlt('I', 'new-invoice', 'New invoice'),
  ctrlAlt('W', 'new-check', 'New check (write check)'),
  ctrlAlt('E', 'new-estimate', 'New estimate'),
  ctrlAlt('X', 'new-expense', 'New expense (inside a form: cancel)'),
  ctrlAlt('R', 'receive-payment', 'Receive payment'),
  ctrlAlt('C', 'customers', 'Customers'),
  ctrlAlt('V', 'vendors', 'Vendors'),
  ctrlAlt('A', 'chart-of-accounts', 'Chart of accounts'),
  ctrlAlt('L', 'all-lists', 'All lists'),
  ctrlAlt('H', 'help', 'Help'),
  ctrlAlt('F', 'search', 'Search transactions'),
  ctrlAlt('D', 'save-and-close', 'Save and close (inside a form)', { scope: 'form' }),
  ctrlAlt('S', 'save-and-new', 'Save and new (inside a form)', { scope: 'form' }),
  ctrlAlt('?', 'shortcuts', 'Show keyboard shortcuts'),
  { id: 'date-next', keys: ['+', '/', '−'], description: 'Next / previous day', scope: 'date' },
  { id: 'date-today', keys: ['T'], description: 'Today', scope: 'date' },
  { id: 'date-month', keys: ['M', '/', 'H'], description: 'First / last day of the month', scope: 'date' },
  { id: 'date-year', keys: ['Y', '/', 'R'], description: 'First / last day of the year', scope: 'date' },
  { id: 'grid-tab', keys: ['Tab'], description: 'Next cell; Tab in the last row adds a row', scope: 'grid' },
  {
    id: 'grid-math',
    keys: ['108*1.085', 'Tab'],
    description: 'Amount and rate fields do the math',
    scope: 'grid',
  },
];

export const SCOPE_LABELS: Record<ShortcutScope, string> = {
  global: 'Anywhere',
  form: 'In a form',
  date: 'In a date field',
  grid: 'In a line-item grid',
};

/** Find the global shortcut a key event triggers, or undefined. Pure, for testing. */
export function matchShortcut(
  e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey' | 'code' | 'key'>,
  defs: ShortcutDef[] = SHORTCUTS,
): ShortcutDef | undefined {
  // Ctrl+Alt (Windows/Linux) or Ctrl+Option (Mac).
  if (!e.ctrlKey || !e.altKey || e.metaKey) return undefined;
  return defs.find(
    (d) => d.code && (d.code === e.code || (d.code === 'Slash' && (e.key === '?' || e.key === '/'))),
  );
}
