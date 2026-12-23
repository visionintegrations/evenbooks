import { Link } from '@tanstack/react-router';
import { VIEW_JOURNALS, type NavLink } from '@/app/nav';
import { useCan } from '@/lib/permissions';

export const ALL_LISTS: (NavLink & { note: string })[] = [
  { label: 'Chart of accounts', to: '/chart-of-accounts', note: 'The accounts your transactions post to' },
  {
    label: 'Journal entries',
    to: '/journal-entries',
    note: 'Entries posted straight to accounts',
    requires: VIEW_JOURNALS,
  },
  { label: 'Customers', to: '/customers', note: 'People and businesses you sell to' },
  { label: 'Vendors', to: '/vendors', note: 'People and businesses you buy from' },
  { label: 'Products and services', to: '/products', note: 'What you sell and buy, with prices' },
  { label: 'Classes', to: '/classes', note: 'Groups such as departments or lines of business' },
  { label: 'Locations', to: '/locations', note: 'Sites, stores or regions you track' },
  { label: 'Recurring transactions', to: '/recurring', note: 'Templates that repeat or are reused' },
  { label: 'Custom fields', to: '/settings/custom-fields', note: 'Extra fields on forms and contacts' },
  { label: 'Rules', to: '/rules', note: 'How bank transactions are categorised' },
  { label: 'Sales tax rates', to: '/sales-tax/rates', note: 'Rates and the agencies they belong to' },
  { label: 'Employees', to: '/team', note: 'People who track time' },
  { label: 'Projects', to: '/projects', note: 'Work you track income and costs for' },
  { label: 'Attachments', to: '/attachments', note: 'Files kept with your records' },
];

/** Gear → All lists (Ctrl+Alt+L): one page of links to every list screen. */
export function AllListsPage() {
  const can = useCan();
  const lists = ALL_LISTS.filter((l) => !l.requires || can(l.requires.subject, l.requires.action));
  return (
    <div className="mx-auto max-w-3xl px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Lists</h1>
      <ul className="mt-4 grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2" aria-label="Lists">
        {lists.map((l) => (
          <li key={l.to}>
            <Link to={l.to} className="font-medium text-primary hover:underline">
              {l.label}
            </Link>
            <p className="text-sm text-muted">{l.note}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
