import { useSyncExternalStore } from 'react';

/** What the program is called until the server says otherwise. */
export const DEFAULT_APP_NAME = 'Evenbooks';

let current = DEFAULT_APP_NAME;
const listeners = new Set<() => void>();

/** The program's display name (set by the system admin). */
export function getAppName(): string {
  return current;
}

/** Empty or missing means the default. */
export function setAppName(name: string | null | undefined): void {
  const next = (typeof name === 'string' && name.trim()) || DEFAULT_APP_NAME;
  if (next === current) return;
  const previous = current;
  current = next;
  if (typeof document !== 'undefined' && document.title === previous) {
    document.title = next;
  }
  listeners.forEach((l) => l());
}

export function useAppName(): string {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getAppName,
    () => DEFAULT_APP_NAME,
  );
}

/** Name of the recovery-code download: `my-books-recovery-codes.txt`. */
export function recoveryCodesFileName(appName: string = current): string {
  const slug = appName
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'evenbooks'}-recovery-codes.txt`;
}

/** Replaces the default name in a text with the current one. */
export function withAppName(text: string, appName: string = current): string {
  return appName === DEFAULT_APP_NAME
    ? text
    : text.split(DEFAULT_APP_NAME).join(appName);
}
