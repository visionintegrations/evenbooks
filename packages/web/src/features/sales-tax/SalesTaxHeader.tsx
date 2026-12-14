import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/misc';
import { useIsSampleData } from '@/data/use-sample-data';
import { cn } from '@/lib/cn';

const TABS = [
  { to: '/sales-tax', label: 'Overview', exact: true },
  { to: '/sales-tax/payments', label: 'Payments', exact: false },
  { to: '/sales-tax/rates', label: 'Rates', exact: false },
  { to: '/sales-tax/liability', label: 'Liability report', exact: false },
] as const;

/** Shared title and tab row for the Sales tax screens. */
export function SalesTaxHeader({ actions, children }: { actions?: ReactNode; children?: ReactNode }) {
  const sample = useIsSampleData();
  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">
          Sales tax {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <div className="flex items-center gap-2">{actions}</div>
      </div>
      {children}
      <nav aria-label="Sales tax" className="mt-3 flex gap-1 border-b border-border">
        {TABS.map((t) => (
          <Link
            key={t.to}
            to={t.to}
            activeOptions={{ exact: t.exact }}
            className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted hover:text-fg"
            activeProps={{ className: cn('border-primary text-fg'), 'aria-current': 'page' }}
          >
            {t.label}
          </Link>
        ))}
      </nav>
    </>
  );
}
