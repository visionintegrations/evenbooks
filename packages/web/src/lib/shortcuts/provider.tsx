import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useWriteLock } from '@/lib/write-lock';
import { matchShortcut } from './registry';

type Handler = (e: KeyboardEvent) => void;
interface Entry {
  handler: Handler;
  /** Higher wins; forms use 1 so their Ctrl+Alt+X (cancel) beats the global "new expense". */
  priority: number;
}

interface ShortcutContextValue {
  register: (id: string, handler: Handler, priority: number) => () => void;
}

const ShortcutContext = createContext<ShortcutContextValue | null>(null);

/** One window keydown listener dispatching to the most recently registered handler for an id. */
export function ShortcutProvider({ children }: { children: ReactNode }) {
  const handlers = useRef(new Map<string, Entry[]>());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const def = matchShortcut(e);
      if (!def) return;
      const stack = handlers.current.get(def.id) ?? [];
      // Highest priority wins; among equals, the most recently registered.
      const entry = stack.reduce<Entry | undefined>(
        (best, x) => (!best || x.priority >= best.priority ? x : best),
        undefined,
      );
      if (entry) {
        e.preventDefault();
        entry.handler(e);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const value = useMemo<ShortcutContextValue>(
    () => ({
      register(id, handler, priority) {
        const entry: Entry = { handler, priority };
        handlers.current.set(id, [...(handlers.current.get(id) ?? []), entry]);
        return () => {
          const s = handlers.current.get(id);
          if (s)
            handlers.current.set(
              id,
              s.filter((x) => x !== entry),
            );
        };
      },
    }),
    [],
  );

  return <ShortcutContext.Provider value={value}>{children}</ShortcutContext.Provider>;
}

/** Register a handler for a shortcut id from the registry while the component is mounted. */
export function useShortcutHandler(id: string, handler: Handler, priority = 0): void {
  const ctx = useContext(ShortcutContext);
  const ref = useRef(handler);
  // A view-only role saves nothing; the key stays taken, so the browser doesn't save the page instead.
  const blocked = useWriteLock() && id.startsWith('save');
  useEffect(() => {
    ref.current = blocked ? () => {} : handler;
  });
  useEffect(() => {
    if (!ctx) return;
    return ctx.register(id, (e) => ref.current(e), priority);
  }, [ctx, id, priority]);
}
