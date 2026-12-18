/**
 * The shared way out of every settings page: a Close (X) at the top, a Done button that stays visible at the
 * bottom, a plain line saying where changes save, and a warning before leaving with unsaved edits (Close, nav
 * link, tab switch, browser back, page unload). Pages report unsaved edits with `useSettingsDirty`.
 */
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { Outlet, useBlocker, useNavigate, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getReturnTo, settingsSaveNote } from './settings-exit';

export const UNSAVED_MESSAGE = 'You have unsaved changes. Leave without saving?';

interface DirtyApi {
  report: (key: string, dirty: boolean) => void;
}
const DirtyContext = createContext<DirtyApi>({ report: () => {} });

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
  const api = useMemo(() => ({ report }), [report]);
  const close = useCloseSettings();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useBlocker({
    shouldBlockFn: () => dirty && !window.confirm(UNSAVED_MESSAGE),
    enableBeforeUnload: () => dirty,
    disabled: !dirty,
  });

  return (
    <DirtyContext.Provider value={api}>
      <div className="relative">
        <div className="mx-auto flex max-w-[1180px] justify-end px-6 pt-3">
          <Button variant="ghost" size="icon-sm" aria-label="Close settings" onClick={close}>
            <X />
          </Button>
        </div>
        {children ?? <Outlet />}
        <div className="sticky bottom-0 border-t border-border bg-surface/95 backdrop-blur">
          <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-3 px-6 py-3">
            <p className="min-w-0 flex-1 text-xs text-muted">{settingsSaveNote(pathname)}</p>
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      </div>
    </DirtyContext.Provider>
  );
}
