import { useSyncExternalStore } from 'react';

/** Tailwind's md breakpoint: the sidebar is a fixed rail from here up and a drawer below. */
export const DESKTOP_QUERY = '(min-width: 768px)';

/** Live `matchMedia` result. Where matchMedia is missing (unit tests) it answers `fallback`. */
export function useMediaQuery(query: string, fallback = true): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
      const mql = window.matchMedia(query);
      mql.addEventListener('change', notify);
      return () => mql.removeEventListener('change', notify);
    },
    () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : fallback),
    () => fallback,
  );
}

export const useIsDesktop = () => useMediaQuery(DESKTOP_QUERY);
