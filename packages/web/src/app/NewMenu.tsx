import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Plus, Search } from 'lucide-react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Kbd, Badge } from '@/components/ui/misc';
import { useIsDesktop } from '@/lib/use-media-query';
import { cn } from '@/lib/cn';
import { useLocalStorage } from '@/lib/use-local-storage';
import { SHORTCUTS } from '@/lib/shortcuts/registry';
import { NEW_MENU, SHOW_PLANNED, visibleNewMenu } from './new-menu';
import { useShell } from './shell-state';
import { useQuery } from '@tanstack/react-query';
import { sq } from '@/data/sales-docs-queries';
import { q } from '@/data/queries';
import { isViewOnly } from '@/lib/write-lock';

const shortcutKeys = (id?: string) => SHORTCUTS.find((s) => s.id === id)?.keys;

/** "+ New" button and its four-column menu (Customers / Vendors / Employees / Other). */
export function NewMenu({ collapsed, className }: { collapsed?: boolean; className?: string }) {
  const desktop = useIsDesktop();
  const { newMenuOpen, setNewMenuOpen } = useShell();
  const [full, setFull] = useLocalStorage('evenbooks.newMenu.full', false);
  const [search, setSearch] = useState('');
  const salesModules = useQuery(sq.modules()).data;
  const purchaseOrders = useQuery(q.purchaseOrdersEnabled()).data;
  const modules = useMemo(
    () => ({ ...salesModules, purchaseOrders: purchaseOrders === true }),
    [salesModules, purchaseOrders],
  );
  const viewOnly = isViewOnly(useQuery(q.abilities()).data);
  const columns = useMemo(
    () => visibleNewMenu(NEW_MENU, { full, showPlanned: SHOW_PLANNED, search, modules, viewOnly }),
    [full, search, modules, viewOnly],
  );

  return (
    <Popover
      open={newMenuOpen}
      onOpenChange={(o) => {
        setNewMenuOpen(o);
        if (!o) setSearch('');
      }}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          title="Create (Ctrl+Alt+N)"
          aria-haspopup="dialog"
          aria-expanded={newMenuOpen}
          onClick={() => setNewMenuOpen(!newMenuOpen)}
          className={cn(
            'flex h-9 items-center justify-center gap-2 rounded-full bg-cta font-semibold text-cta-fg shadow-sm hover:bg-cta-hover',
            collapsed ? 'mx-auto w-9' : 'w-full px-4',
            className,
          )}
        >
          <Plus className="size-4" strokeWidth={2.5} />
          {collapsed ? <span className="sr-only">New</span> : 'New'}
        </button>
      </PopoverAnchor>
      <PopoverContent
        side={desktop ? 'right' : 'bottom'}
        align={desktop ? 'start' : 'end'}
        sideOffset={desktop ? 14 : 6}
        collisionPadding={desktop ? 8 : 4}
        aria-label="Create new"
        className="max-h-[var(--radix-popover-content-available-height)] w-[calc(100vw-0.5rem)] overflow-y-auto p-0 md:w-[min(880px,calc(100vw-260px))]"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (document.getElementById('new-menu-search') as HTMLInputElement | null)?.focus();
        }}
      >
        <div className="border-b border-border p-3">
          <label className="relative block">
            <span className="sr-only">Find a form</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
            <input
              id="new-menu-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Create new"
              className="h-8 w-full rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
            />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-4 px-4 py-3 sm:grid-cols-2 md:grid-cols-4 md:gap-6 md:px-5 md:py-4">
          {columns.map((col) => (
            <section key={col.heading} aria-labelledby={`new-col-${col.heading}`}>
              <h3
                id={`new-col-${col.heading}`}
                className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle"
              >
                {col.heading}
              </h3>
              <ul className="space-y-0.5">
                {col.items.map((item) => {
                  const keys = shortcutKeys(item.shortcut);
                  return (
                    <li key={item.label}>
                      <Link
                        to={item.to}
                        onClick={() => setNewMenuOpen(false)}
                        className="group flex items-center justify-between gap-2 whitespace-nowrap rounded-sm px-2 py-1.5 text-sm text-fg hover:bg-primary-soft max-md:min-h-10"
                      >
                        <span className="flex items-center gap-1.5">
                          {item.label}
                          {!item.available ? (
                            <Badge tone="neutral" className="px-1.5 py-0 text-[10px]">
                              Soon
                            </Badge>
                          ) : null}
                        </span>
                        {keys ? (
                          <span className="hidden gap-0.5 group-hover:flex" aria-label={keys.join('+')}>
                            {keys.map((k) => (
                              <Kbd key={k}>{k}</Kbd>
                            ))}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
                {col.items.length === 0 ? (
                  <li className="px-2 py-1.5 text-sm text-subtle">No matches</li>
                ) : null}
              </ul>
            </section>
          ))}
        </div>
        {!search ? (
          <div className="border-t border-border px-5 py-2.5">
            <button
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              onClick={() => setFull(!full)}
            >
              {full ? 'Show less' : 'Show more'}
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
