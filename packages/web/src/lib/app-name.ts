import { useSyncExternalStore } from 'react';

/** What the program is called until the server says otherwise. */
export const DEFAULT_APP_NAME = 'Evenbooks';

let current = DEFAULT_APP_NAME;
const listeners = new Set<() => void>();

/** The program's display name, for text outside React components. */
export function getAppName(): string {
  return current;
}

/** Sets the display name (the server's answer); empty or missing means the default. */
export function setAppName(name: string | null | undefined): void {
  const next = name?.trim() || DEFAULT_APP_NAME;
  if (next === current) return;
  current = next;
  if (typeof document !== 'undefined') document.title = next;
  listeners.forEach((l) => l());
}

/** Replaces the default name in a fixed text with the current one. */
export function withAppName(text: string): string {
  return current === DEFAULT_APP_NAME ? text : text.split(DEFAULT_APP_NAME).join(current);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The program's display name; the one place components get it from. */
export function useAppName(): string {
  return useSyncExternalStore(subscribe, getAppName, () => DEFAULT_APP_NAME);
}
