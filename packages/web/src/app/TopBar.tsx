import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { REPORTS, searchReports } from '@/features/reports/catalog';
import {
  Bell,
  Building2,
  Check,
  ChevronDown,
  CircleHelp,
  Keyboard,
  LogOut,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  UserRound,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Badge, Kbd } from '@/components/ui/misc';
import { q } from '@/data/queries';
import { membersQ } from '@/data/members/queries';
import { ds } from '@/data/source';
import { signOut, useSession } from '@/lib/auth/session';
import { useTheme } from '@/lib/theme';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { CURRENT_USER } from '@/mocks/fixtures/company';
import { ENGINE_GROUPS, engineSearchRow, type EngineGroup } from './global-search';
import { HUBS } from './nav';
import { useShell } from './shell-state';
import { GearMenu } from './GearMenu';
import { useIsSampleData } from '@/data/use-sample-data';

const iconBtn =
  'relative inline-flex size-9 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-fg';

export function TopBar() {
  const sample = useIsSampleData();
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-topbar px-4">
      <CompanySwitcher />
      <GlobalSearch />
      <div className="ml-auto flex items-center gap-1">
        {sample ? (
          <Badge tone="warning" className="mr-2" title="Screens read in-repo fixtures, not the engine">
            Sample data
          </Badge>
        ) : null}
        <GearMenu />
        <HelpButton />
        <Notifications />
        <UserMenu />
      </div>
    </header>
  );
}

function CompanySwitcher() {
  const session = useSession();
  const sample = useIsSampleData();
  // M8 P9a: signed-in sessions show the real company name; switching between companies arrives in P9b.
  const company = useQuery({ ...q.companySettings(), enabled: !sample });
  const sampleOrgs = useQuery({ ...q.organizations(), enabled: sample });
  const orgs = sample
    ? (sampleOrgs.data ?? [])
    : company.data
      ? [{ id: session?.organizationId ?? 'current', name: company.data.name }]
      : [];
  const [currentId, setCurrentId] = useState(session?.organizationId ?? 'demo-org');
  const current = orgs.find((o) => o.id === currentId) ?? orgs[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex max-w-[260px] items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
          <Building2 className="size-4" />
        </span>
        <span className="truncate text-[15px] font-semibold" data-testid="company-name">
          {current?.name ?? 'Your company'}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>{sample ? 'Switch company' : 'Your company'}</DropdownMenuLabel>
        {sample
          ? orgs.map((o) => (
              <DropdownMenuItem key={o.id} onSelect={() => setCurrentId(o.id)}>
                <Building2 />
                <span className="flex-1">{o.name}</span>
                {o.id === current?.id ? <Check className="!text-primary" /> : null}
              </DropdownMenuItem>
            ))
          : // Not a menu item until switching companies exists (P9b): it only shows the open company.
            orgs.map((o) => (
              <div
                key={o.id}
                className="flex items-center gap-2 px-2 py-1.5 text-sm [&_svg]:size-4 [&_svg]:text-muted"
                data-testid="current-company"
              >
                <Building2 />
                <span className="flex-1">{o.name}</span>
              </div>
            ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>Add a company…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface SearchResult {
  group: EngineGroup | 'Pages' | 'Reports';
  label: string;
  sub?: string;
  to: string;
}

function GlobalSearch() {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  // M8 P6 (G16): transactions, contacts, items and accounts come from the engine search (debounced).
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const engine = useQuery({
    queryKey: ['search', query],
    queryFn: () => ds().search(query, 10),
    enabled: query.length > 0,
    staleTime: 15_000,
  });

  useShortcutHandler('search', () => inputRef.current?.focus());

  const results = useMemo<SearchResult[]>(() => {
    const s = text.trim().toLowerCase();
    if (!s) return [];
    const found = (engine.data ?? []).map<SearchResult>(engineSearchRow);
    const pages = HUBS.flatMap((h) => h.links.map((l) => ({ ...l, hub: h.label })))
      .filter((l) => l.label.toLowerCase().includes(s))
      .slice(0, 5)
      .map<SearchResult>((l) => ({ group: 'Pages', label: l.label, sub: l.hub, to: l.to }));
    const reports = searchReports(
      s,
      REPORTS.filter((r) => r.available),
    )
      .slice(0, 5)
      .map<SearchResult>((r) => ({
        group: 'Reports',
        label: r.name,
        sub: r.category,
        to: `/reports/${r.key}`,
      }));
    return [...found, ...pages, ...reports];
  }, [text, engine.data]);

  const groups = [...ENGINE_GROUPS, 'Pages', 'Reports'] as const;
  const searching = engine.isFetching && !engine.data;

  return (
    <Popover open={open && text.trim().length > 0} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded={open && results.length > 0}
            aria-controls="global-search-results"
            aria-label="Search"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && results[0]) {
                void navigate({ to: results[0].to });
                setOpen(false);
              }
            }}
            placeholder="Search transactions, contacts, reports"
            className="h-9 w-full rounded-full border border-border bg-surface-2 pl-9 pr-16 text-sm outline-none focus:border-primary focus:bg-surface"
          />
          <span className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 gap-0.5 lg:flex">
            <Kbd>Ctrl</Kbd>
            <Kbd>Alt</Kbd>
            <Kbd>F</Kbd>
          </span>
        </div>
      </PopoverAnchor>
      <PopoverContent
        id="global-search-results"
        className="w-[var(--radix-popover-trigger-width)] min-w-[28rem] p-1"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {engine.isError ? (
          <p className="px-3 py-2 text-sm text-danger">Search isn’t available right now.</p>
        ) : null}
        {results.length === 0 ? (
          <p className="px-3 py-2 text-sm text-muted">
            {searching ? 'Searching…' : 'No matches. Try a name, number, amount or report.'}
          </p>
        ) : (
          groups.map((g) => {
            const items = results.filter((r) => r.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="py-1">
                <p className="px-3 py-1 text-xs font-semibold uppercase tracking-wide text-subtle">{g}</p>
                {items.map((r) => (
                  <Link
                    key={`${g}-${r.to}-${r.label}`}
                    to={r.to}
                    onClick={() => setOpen(false)}
                    className="flex items-center justify-between rounded-sm px-3 py-1.5 text-sm hover:bg-primary-soft"
                  >
                    <span className="truncate">{r.label}</span>
                    {r.sub ? <span className="ml-3 shrink-0 text-xs text-subtle">{r.sub}</span> : null}
                  </Link>
                ))}
              </div>
            );
          })
        )}
        <div className="border-t border-border px-3 py-1.5">
          <Link
            to="/$"
            params={{ _splat: 'search' }}
            className="text-sm text-primary hover:underline"
            onClick={() => setOpen(false)}
          >
            Advanced search
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function HelpButton() {
  const { setHelpOpen } = useShell();
  useShortcutHandler('help', () => setHelpOpen(true));
  return (
    <button
      type="button"
      className={iconBtn}
      aria-label="Help"
      title="Help (Ctrl+Alt+H)"
      onClick={() => setHelpOpen(true)}
    >
      <CircleHelp className="size-5" />
    </button>
  );
}

function Notifications() {
  const { data = [] } = useQuery(q.notifications());
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={iconBtn} aria-label={`Notifications (${data.length})`}>
        <Bell className="size-5" />
        {data.length ? (
          <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-danger text-[10px] font-bold text-white">
            {data.length}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel>Notifications</DropdownMenuLabel>
        {data.map((n) => (
          <DropdownMenuItem key={n.id} className="flex-col items-start gap-0.5">
            <span>{n.text}</span>
            <span className="text-xs text-subtle">{n.when}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const session = useSession();
  const [theme, , toggle] = useTheme();
  const { setShortcutsOpen } = useShell();
  const navigate = useNavigate();
  // The signed-in person's name (sample data: the fixture user); the email until it loads.
  const me = useQuery(membersQ.me());
  const firstName = me.data?.firstName ?? (session?.mode === 'api' ? '' : CURRENT_USER.firstName);
  const lastName = me.data?.lastName ?? (session?.mode === 'api' ? '' : CURRENT_USER.lastName);
  const fullName = `${firstName} ${lastName}`.trim();
  const initials =
    `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase() ||
    (session?.email ?? '?').charAt(0).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="ml-1 flex size-9 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-fg"
        aria-label="Your profile"
      >
        {initials}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <div className="px-2 py-2">
          <p className="font-semibold" data-testid="profile-menu-name">
            {fullName || session?.email}
          </p>
          <p className="text-xs text-muted">{session?.email ?? CURRENT_USER.email}</p>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void navigate({ to: '/account/profile' })}>
          <UserRound /> Profile
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void navigate({ to: '/account/security' })}>
          <ShieldCheck /> Sign-in &amp; security
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault();
            toggle();
          }}
        >
          {theme === 'dark' ? <Sun /> : <Moon />} {theme === 'dark' ? 'Light theme' : 'Dark theme'}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setShortcutsOpen(true)}>
          <Keyboard /> Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            signOut();
            void navigate({ to: '/login' });
          }}
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
