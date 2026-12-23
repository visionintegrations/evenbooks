import { Building2, Check, Plus } from 'lucide-react';
import { useCompanies } from '@/app/CompanySwitcher';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useIsSampleData } from '@/data/use-sample-data';

/** Gear → Switch company (M8 P9b, G24): every company the user belongs to, with Open on the others. */
export function SwitchCompanyPage() {
  const sample = useIsSampleData();
  const { list, companies, currentId, open, addCompany } = useCompanies();
  return (
    <div className="mx-auto max-w-2xl px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">
        Switch company {sample ? <Badge tone="warning">Sample data</Badge> : null}
      </h1>
      <p className="mt-1 text-sm text-muted">
        These are the companies your sign-in can open. Opening one takes you to its Home page.
      </p>
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <Loading label="Loading your companies…" />
      ) : (
        <ul
          className="mt-5 divide-y divide-border rounded-md border border-border bg-surface"
          aria-label="Your companies"
        >
          {companies.map((c) => {
            const isOpen = c.id === currentId;
            return (
              <li key={c.id} className="flex items-center gap-3 px-4 py-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
                  <Building2 className="size-4" />
                </span>
                <span className="flex-1">
                  <span className="block font-medium">{c.name}</span>
                  {c.baseCurrency ? (
                    <span className="block text-xs text-subtle">Home currency {c.baseCurrency}</span>
                  ) : null}
                </span>
                {c.accessDeactivated ? (
                  <span className="text-sm text-muted">Not available</span>
                ) : isOpen ? (
                  <span className="flex items-center gap-1 text-sm text-muted">
                    <Check className="size-4 text-primary" /> Open now
                  </span>
                ) : (
                  <Button size="sm" onClick={() => open(c.id)} aria-label={`Open ${c.name}`}>
                    Open
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-4">
        <Button onClick={addCompany ?? undefined} disabled={!addCompany}>
          <Plus className="size-4" /> Add a company
        </Button>
        {!addCompany ? <p className="mt-1 text-xs text-subtle">Not available with sample data.</p> : null}
      </div>
    </div>
  );
}
