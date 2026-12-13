import { useCallback, useRef } from 'react';

/** Wraps `fn` so a call made while an earlier one is still running is ignored. */
export const singleFlight =
  <A extends unknown[]>(busy: { current: boolean }, fn: (...args: A) => Promise<unknown>) =>
  async (...args: A): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    try {
      await fn(...args);
    } finally {
      busy.current = false;
    }
  };

/**
 * Guards a form's save so it cannot run twice at once. The guard is a ref, set synchronously,
 * because `saving` state updates land after the next render: two quick Ctrl+S presses would both
 * see `saving === false` and post twice.
 */
export function useInFlight() {
  const busy = useRef(false);
  return useCallback(
    <A extends unknown[]>(fn: (...args: A) => Promise<unknown>) => singleFlight(busy, fn),
    [],
  );
}
