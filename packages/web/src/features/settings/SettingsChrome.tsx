/**
 * The shared way out of every settings page: a Close (X) at the top, a Done button that stays visible at the
 * bottom, a plain line saying where changes save, and a warning before leaving with unsaved edits (Close, nav
 * link, tab switch, browser back, page unload). Pages report unsaved edits with `useSettingsDirty`.
 */
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Outlet, useBlocker, useNavigate, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getReturnTo, settingsSaveNote } from './settings-exit';

export const UNSAVED_MESSAGE = 'You have unsaved changes. Leave without saving?';

/** Ask before discarding edits (closing a drawer or dialog by hand). True when it is fine to go on. */
export function confirmDiscard(dirty: boolean): boolean {
  return !dirty || window.confirm(UNSAVED_MESSAGE);
}

interface DirtyApi {
  report: (key: string, dirty: boolean) => void;
  /** Let the next navigation through without asking: call it right before navigating after a successful save. */
  allowLeave: () => void;
}
const DirtyContext = createContext<DirtyApi>({ report: () => {}, allowLeave: () => {} });

/**
 * After a successful save, call the returned function just before navigating. The blocker reads the dirty flag
 * from the last render, and a save callback runs before React re-renders, so without this the guard would still
 * see the saved form as unsaved and ask a false "Leave without saving?".
 */
export function useAllowLeave() {
  return useContext(DirtyContext).allowLeave;
}

/** Report whether this component holds unsaved edits. Safe outside the chrome (does nothing). */
export function useSettingsDirty(dirty: boolean) {
  const { report } = useContext(DirtyContext);
  const key = useId();
  useEffect(() => {
    report(key, dirty);
    return () => report(key, false);
  }, [report, key, dirty]);
}

export function useCloseSettings() {
  const navigate = useNavigate();
  return useCallback(() => {
    void navigate({ to: getReturnTo() });
  }, [navigate]);
}

export function SettingsChrome({ children }: { children?: React.ReactNode }) {
  const [dirtyKeys, setDirtyKeys] = useState<ReadonlySet<string>>(new Set());
  const report = useCallback((key: string, dirty: boolean) => {
    setDirtyKeys((prev) => {
      if (prev.has(key) === dirty) return prev;
      const next = new Set(prev);
      if (dirty) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const dirty = dirtyKeys.size > 0;
  const leaveAllowed = useRef(false);
  const allowLeave = useCallback(() => {
    leaveAllowed.current = true;
  }, []);
  const api = useMemo(() => ({ report, allowLeave }), [report, allowLeave]);
  const close = useCloseSettings();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  // A stale allowance must not outlive the navigation it was meant for.
  useEffect(() => {
    leaveAllowed.current = false;
  }, [pathname]);

  useBlocker({
    shouldBlockFn: () => {
      if (leaveAllowed.current) {
        leaveAllowed.current = false;
        return false;
      }
      return dirty && !window.confirm(UNSAVED_MESSAGE);
    },
    enableBeforeUnload: () => dirty,
    disabled: !dirty,
  });

  return (
    <DirtyContext.Provider value={api}>
      <div className="relative">
        <div className="mx-auto flex max-w-[1180px] justify-end px-6 pt-3">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close settings"
            className="max-sm:size-11"
            onClick={close}
          >
            <X />
          </Button>
        </div>
        {children ?? <Outlet />}
        <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 backdrop-blur">
          <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-3 px-6 py-3">
            <p className="min-w-0 flex-1 text-xs text-muted">{settingsSaveNote(pathname)}</p>
            <Button readOnlyOk variant="primary" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      </div>
    </DirtyContext.Provider>
  );
}
