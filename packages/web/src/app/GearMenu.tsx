import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Settings } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/** Gear (settings) mega-menu, four columns (spec 1.2). Items QBO has that Evenbooks skips are left out. */
const COLUMNS: { heading: string; items: { label: string; to: string }[] }[] = [
  {
    heading: 'Your company',
    items: [
      { label: 'Account and settings', to: '/settings' },
      { label: 'Payments', to: '/settings/payments' },
      { label: 'Manage users', to: '/settings/users' },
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
      { label: 'Attachments', to: '/attachments' },
      { label: 'Custom fields', to: '/settings/custom-fields' },
      { label: 'Tags', to: '/tags' },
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
      { label: 'Audit log', to: '/audit-log' },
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
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="inline-flex size-9 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-fg"
        aria-label="Settings"
        title="Settings"
      >
        <Settings className="size-5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[680px] p-0" aria-label="Settings menu">
        <div className="grid grid-cols-4 gap-4 p-5">
          {COLUMNS.map((col) => (
            <section key={col.heading}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">
                {col.heading}
              </h3>
              <ul className="space-y-0.5">
                {col.items.map((i) => (
                  <li key={i.label}>
                    <Link
                      to={i.to}
                      onClick={() => setOpen(false)}
                      className="block rounded-sm px-2 py-1.5 text-sm hover:bg-primary-soft"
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
