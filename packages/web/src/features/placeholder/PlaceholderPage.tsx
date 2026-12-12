import { Link } from '@tanstack/react-router';
import { Construction } from 'lucide-react';
import { HUBS } from '@/app/nav';
import { NEW_MENU } from '@/app/new-menu';

function labelFor(path: string): string {
  for (const h of HUBS) for (const l of h.links) if (l.to === path) return l.label;
  for (const c of NEW_MENU) for (const i of c.items) if (i.to === path) return i.label;
  const last = path.split('/').filter(Boolean).pop() ?? 'Page';
  return last.replace(/-/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
}

/** Routes that exist in the navigation but are not built yet. */
export function PlaceholderPage({ path }: { path: string }) {
  const label = labelFor(path);
  return (
    <div className="mx-auto max-w-xl px-6 py-20 text-center">
      <Construction className="mx-auto size-10 text-subtle" />
      <h1 className="mt-4 text-2xl font-semibold">{label}</h1>
      <p className="mt-2 text-muted">
        This screen is planned. Phase 1 builds the five mockup screens first: the dashboard, invoice form,
        customers, bank transactions and the Profit and Loss report.
      </p>
      <Link to="/dashboard" className="mt-6 inline-block text-sm font-medium text-primary hover:underline">
        Back to Home
      </Link>
    </div>
  );
}
