import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Check, Plus } from 'lucide-react';
import { useCompanies } from '@/app/CompanySwitcher';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { setDefaultWorkspace } from '@/data/engine/companies';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';

/** Gear → Switch company (M8 P9b, G24): every company the user belongs to, with Open on the others. */
export function SwitchCompanyPage() {
  const sample = useIsSampleData();
  const { list, companies, currentId, open, addCompany } = useCompanies();
  const client = useQueryClient();
  const makeDefault = useMutation({
    mutationFn: setDefaultWorkspace,
    // Either way, read the list again: it says which one is the default now.
    onSettled: () => client.invalidateQueries({ queryKey: ['companies'] }),
  });
  // Its button is disabled while saving and gone afterwards, which drops focus. Put it back in the same row.
  const rows = useRef<HTMLUListElement>(null);
  const { status, variables } = makeDefault;
  useEffect(() => {
    if (status !== 'success' && status !== 'error') return;
    if (document.activeElement !== document.body) return;
    const row = rows.current?.querySelector<HTMLElement>(`[data-company="${variables}"]`);
    (row?.querySelector<HTMLElement>('button:not(:disabled)') ?? row)?.focus();
  }, [status, variables]);
  // With one company there is nothing to choose.
  const choosable = !sample && companies.length > 1;
  return (
    <div className="mx-auto max-w-2xl px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">
        Switch company {sample ? <Badge tone="warning">Sample data</Badge> : null}
      </h1>
      <p className="mt-1 text-sm text-muted">
        These are the companies your sign-in can open. Opening one takes you to its Home page.
        {choosable ? ' Your default company is the one that opens after you sign in.' : ''}
      </p>
      {makeDefault.isError ? (
        <div className="mt-4">
          <FormAlert>{errorMessage(makeDefault.error)}</FormAlert>
        </div>
      ) : null}
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <Loading label="Loading your companies…" />
      ) : (
        <ul
          ref={rows}
          className="mt-5 divide-y divide-border rounded-md border border-border bg-surface"
          aria-label="Your companies"
        >
          {companies.map((c) => {
            const isOpen = c.id === currentId;
            return (
              <li
                key={c.id}
                data-company={c.id}
                tabIndex={-1}
                className="flex flex-wrap items-center gap-3 px-4 py-3"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
                  <Building2 className="size-4" />
                </span>
                <span className="min-w-36 flex-1 break-words">
                  <span className="block font-medium">{c.name}</span>
                  {c.baseCurrency ? (
                    <span className="block text-xs text-subtle">Home currency {c.baseCurrency}</span>
                  ) : null}
                </span>
                <span className="ml-auto flex items-center gap-3">
                  {choosable && c.isDefault ? <Badge tone="positive">Default</Badge> : null}
                  {choosable && !c.isDefault && !c.accessDeactivated ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={makeDefault.isPending}
                      onClick={() => makeDefault.mutate(c.id)}
                      aria-label={`Make ${c.name} your default company`}
                    >
                      Make default
                    </Button>
                  ) : null}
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
                </span>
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
