import { Link } from '@tanstack/react-router';
import { Star } from 'lucide-react';
import { Input } from '@/components/ui/input';

/** Minimal Reports centre stub (screen 8 is a later mockup); links the P&L viewer. */
const SECTIONS: { title: string; reports: { name: string; to?: string }[] }[] = [
  {
    title: 'Favorites',
    reports: [
      { name: 'Profit and Loss', to: '/reports/profit-and-loss' },
      { name: 'Balance Sheet' },
      { name: 'Accounts receivable aging summary' },
    ],
  },
  {
    title: 'Business overview',
    reports: [
      { name: 'Balance Sheet' },
      { name: 'Balance Sheet Comparison' },
      { name: 'Profit and Loss', to: '/reports/profit-and-loss' },
      { name: 'Profit and Loss Comparison' },
      { name: 'Profit and Loss Detail' },
      { name: 'Statement of Cash Flows' },
    ],
  },
  {
    title: 'Who owes you',
    reports: [
      { name: 'Accounts receivable aging summary' },
      { name: 'Customer Balance Summary' },
      { name: 'Open Invoices' },
    ],
  },
  {
    title: 'Moving from QuickBooks',
    reports: [{ name: 'Tie out to QuickBooks reports', to: '/tie-out' }],
  },
];

export function ReportsCentrePage() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Reports</h1>
        <Input
          type="search"
          placeholder="Find report by name"
          aria-label="Find report by name"
          className="w-72"
        />
      </div>
      <div className="mt-6 space-y-6">
        {SECTIONS.map((s) => (
          <section key={s.title} className="rounded-lg border border-border bg-surface">
            <h2 className="border-b border-border px-4 py-2.5 font-semibold">{s.title}</h2>
            <ul className="grid grid-cols-2 gap-x-6 px-4 py-2">
              {s.reports.map((r) => (
                <li
                  key={r.name}
                  className="flex items-center justify-between border-b border-border py-2 text-sm last:border-0"
                >
                  {r.to ? (
                    <Link to={r.to} className="text-primary hover:underline">
                      {r.name}
                    </Link>
                  ) : (
                    <span className="text-muted">{r.name}</span>
                  )}
                  <Star className="size-4 text-subtle" aria-label="Favorite" />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
