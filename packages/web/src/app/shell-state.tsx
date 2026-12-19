import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

interface ShellState {
  newMenuOpen: boolean;
  setNewMenuOpen: (v: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (v: boolean) => void;
  navOpen: boolean;
  setNavOpen: (v: boolean) => void;
  helpOpen: boolean;
  setHelpOpen: (v: boolean) => void;
}

const Ctx = createContext<ShellState | null>(null);

export function ShellStateProvider({ children }: { children: ReactNode }) {
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const value = useMemo(
    () => ({
      newMenuOpen,
      setNewMenuOpen,
      shortcutsOpen,
      setShortcutsOpen,
      helpOpen,
      setHelpOpen,
      navOpen,
      setNavOpen,
    }),
    [newMenuOpen, shortcutsOpen, helpOpen, navOpen],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useShell(): ShellState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useShell outside ShellStateProvider');
  return v;
}
