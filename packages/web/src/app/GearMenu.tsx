import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Settings } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fxQ } from '@/data/queries';
import { useSession } from '@/lib/auth/session';
import { useCan } from '@/lib/permissions';

/** Gear (settings) mega-menu, four columns (spec 1.2). Items QBO has that Evenbooks skips are left out. */
/** `fxOnly`: shown only while multi-currency is on (M8-FX). */
type Item = { label: string; to: string; adminOnly?: boolean; fxOnly?: boolean };
export const GEAR_COLUMNS: { heading: string; items: Item[] }[] = [
  {
    heading: 'Your company',
    items: [
      { label: 'Account and settings', to: '/settings' },
      { label: 'Payments', to: '/settings/payments' },
      { label: 'Manage users', to: '/settings/users' },
      // P10a: administrators of a signed-in company only (the engine checks `manage all`).
      { label: 'API keys', to: '/settings/api-keys', adminOnly: true },
      { label: 'Custom form styles', to: '/settings/forms' },
      { label: 'Chart of accounts', to: '/chart-of-accounts' },
    ],
  },
  {
    heading: 'Lists',
    items: [
      { label: 'All lists', to: '/lists' },
      { label: 'Products and services', to: '/products' },
      { label: 'Recurring transactions', to: '/recurring' },
      { label: 'Currencies', to: '/currencies', fxOnly: true },
      { label: 'Attachments', to: '/attachments' },
      { label: 'Custom fields', to: '/settings/custom-fields' },
      { label: 'Classes and locations', to: '/classes' },
      { label: 'Rules', to: '/rules' },
    ],
  },
  {
    heading: 'Tools',
    items: [
      { label: 'Import data', to: '/migration' },
      { label: 'Export data', to: '/export' },
      { label: 'Reconcile', to: '/reconcile' },
      { label: 'Tie out to QuickBooks reports', to: '/tie-out' },
      { label: 'Budgeting', to: '/budgets' },
      { label: 'Audit log', to: '/reports/audit-log' },
    ],
  },
  {
    heading: 'Profile',
    items: [
      { label: 'Feedback', to: '/feedback' },
      { label: 'Privacy', to: '/privacy' },
      { label: 'Switch company', to: '/switch-company' },
      { label: 'Your account', to: '/account/profile' },
    ],
  },
];

export function GearMenu() {
  const [open, setOpen] = useState(false);
  const can = useCan();
  const session = useSession();
  const admin = session?.mode === 'api' && can('all', 'manage');
  const fxOn = Boolean(useQuery({ ...fxQ.settings(), enabled: open }).data?.enabled);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="inline-flex size-9 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-fg"
        aria-label="Settings"
        title="Settings"
      >
        <Settings className="size-5" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={4}
        aria-label="Settings menu"
        className="max-h-[var(--radix-popover-content-available-height)] w-[calc(100vw-0.5rem)] overflow-y-auto p-0 md:w-[680px]"
      >
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 md:grid-cols-4 md:gap-4 md:p-5">
          {GEAR_COLUMNS.map((col) => (
            <section key={col.heading}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">
                {col.heading}
              </h3>
              <ul className="space-y-0.5">
                {col.items
                  .filter((i) => (!i.adminOnly || admin) && (!i.fxOnly || fxOn))
                  .map((i) => (
                    <li key={i.label}>
                      <Link
                        to={i.to}
                        onClick={() => setOpen(false)}
                        className="flex items-center rounded-sm px-2 py-1.5 text-sm hover:bg-primary-soft max-md:min-h-10"
                      >
                        {i.label}
                      </Link>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
