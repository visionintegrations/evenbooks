import { useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronDown, ChevronRight, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { LogoMark } from '@/components/brand/Logo';
import { cn } from '@/lib/cn';
import { useLocalStorage } from '@/lib/use-local-storage';
import { useAppName } from '@/lib/app-name';
import { useCan } from '@/lib/permissions';
import { HUBS, MORE_APPS_ICON, RAIL, type NavHub } from './nav';
import { NewMenu } from './NewMenu';

function isActive(pathname: string, to: string) {
  return pathname === to || (to !== '/' && pathname.startsWith(`${to}/`));
}

const linkBase =
  'flex min-h-10 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13.5px] md:min-h-0 text-sidebar-fg hover:bg-sidebar-hover';

/**
 * Left navigation (spec 0.1 + 1.3): fixed rail (+ New, Home, Reports), then the
 * pinned hubs expanded with their sub-pages visible, then the remaining hubs under "More apps".
 */
export function Sidebar({ variant = 'rail' }: { variant?: 'rail' | 'drawer' }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const appName = useAppName();
  const [storedCollapsed, setCollapsed] = useLocalStorage('evenbooks.nav.collapsed', false);
  const drawer = variant === 'drawer';
  const collapsed = !drawer && storedCollapsed;
  const [closedHubs, setClosedHubs] = useLocalStorage<string[]>('evenbooks.nav.closedHubs', []);
  const [moreOpen, setMoreOpen] = useState(false);
  const can = useCan();
  const hubs = HUBS.map((h) => ({
    ...h,
    links: h.links.filter((l) => !l.requires || can(l.requires.subject, l.requires.action)),
  }));
  const pinned = hubs.filter((h) => h.pinned);
  const others = hubs.filter((h) => !h.pinned);

  const toggleHub = (id: string) =>
    setClosedHubs(closedHubs.includes(id) ? closedHubs.filter((x) => x !== id) : [...closedHubs, id]);

  const hub = (h: NavHub) => {
    const open = !closedHubs.includes(h.id);
    const Icon = h.icon;
    const hubActive = h.links.some((l) => isActive(pathname, l.to));
    if (collapsed) {
      const first = h.links[0];
      return (
        <li key={h.id}>
          <Link
            to={first?.to ?? '/'}
            title={h.label}
            className={cn(linkBase, 'justify-center px-0', hubActive && 'bg-sidebar-active text-white')}
          >
            <Icon className="size-[18px]" />
            <span className="sr-only">{h.label}</span>
          </Link>
        </li>
      );
    }
    return (
      <li key={h.id} className="mt-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => toggleHub(h.id)}
          className="flex min-h-10 md:min-h-0 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13.5px] font-semibold text-white hover:bg-sidebar-hover"
        >
          <Icon className="size-[18px] text-sidebar-muted" />
          <span className="flex-1">{h.label}</span>
          {open ? (
            <ChevronDown className="size-3.5 text-sidebar-muted" />
          ) : (
            <ChevronRight className="size-3.5 text-sidebar-muted" />
          )}
        </button>
        {open ? (
          <ul className="mb-1 mt-0.5 space-y-px">
            {h.links.map((l) => {
              const active = isActive(pathname, l.to);
              return (
                <li key={l.to}>
                  <Link
                    to={l.to}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex min-h-10 items-center md:block md:min-h-0 rounded-md py-1 pl-[38px] pr-2 text-[13px] text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-fg',
                      active && 'bg-sidebar-active font-medium text-white',
                    )}
                  >
                    {l.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}
      </li>
    );
  };

  const MoreIcon = MORE_APPS_ICON;

  return (
    <nav
      aria-label="Main"
      className={cn(
        'flex h-full flex-col bg-sidebar text-sidebar-fg',
        drawer ? 'min-h-0 flex-1' : 'shrink-0 transition-[width]',
        !drawer && (collapsed ? 'w-[60px]' : 'w-[232px]'),
      )}
    >
      <div
        className={cn(
          'flex h-14 items-center gap-2 px-4',
          collapsed && 'justify-center px-0',
          drawer && 'hidden',
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#3730a3]">
          <LogoMark className="size-6" title={appName} />
        </span>
        {!collapsed ? (
          <span className="text-[17px] font-bold tracking-tight text-white">{appName}</span>
        ) : null}
      </div>
      {drawer ? null : (
        <div className={cn('px-3 pb-2', collapsed && 'px-2')}>
          <NewMenu collapsed={collapsed} />
        </div>
      )}
      <div className="scrollbar-thin flex-1 overflow-y-auto px-2 pb-3">
        <ul className="space-y-px border-b border-white/10 pb-2">
          {RAIL.map((r) => {
            const Icon = r.icon;
            const active = isActive(pathname, r.to);
            return (
              <li key={r.to}>
                <Link
                  to={r.to}
                  title={collapsed ? r.label : undefined}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    linkBase,
                    collapsed && 'justify-center px-0',
                    active && 'bg-sidebar-active font-medium text-white',
                  )}
                >
                  <Icon className="size-[18px]" />
                  {collapsed ? <span className="sr-only">{r.label}</span> : r.label}
                </Link>
              </li>
            );
          })}
        </ul>
        {!collapsed ? (
          <p className="px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted">
            Pinned
          </p>
        ) : null}
        <ul className={cn(collapsed && 'mt-2 space-y-px')}>{pinned.map(hub)}</ul>
        <div className="mt-2 border-t border-white/10 pt-2">
          {collapsed ? (
            <ul className="space-y-px">{others.map(hub)}</ul>
          ) : (
            <>
              <button
                type="button"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(!moreOpen)}
                className="flex min-h-10 md:min-h-0 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13.5px] text-sidebar-fg hover:bg-sidebar-hover"
              >
                <MoreIcon className="size-[18px] text-sidebar-muted" />
                <span className="flex-1">More apps</span>
                {moreOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
              {moreOpen ? <ul>{others.map(hub)}</ul> : null}
            </>
          )}
        </div>
      </div>
      {drawer ? null : (
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          className="flex h-10 items-center gap-2 border-t border-white/10 px-4 text-[13px] text-sidebar-muted hover:text-white"
          aria-label={collapsed ? 'Expand menu' : 'Collapse menu'}
        >
          {collapsed ? <PanelLeftOpen className="mx-auto size-4" /> : <PanelLeftClose className="size-4" />}
          {!collapsed ? 'Collapse menu' : null}
        </button>
      )}
    </nav>
  );
}
