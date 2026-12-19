import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError } from '@/lib/api/errors';
import { signOut } from '@/lib/auth/session';
import { useCompanies } from './CompanySwitcher';

/**
 * Wraps the signed-in screens. If the open company is suspended, nothing else is shown: one plain page with
 * who to ask, the user's other companies and Sign out. Everything else renders as usual (also while checking).
 */
export function SuspendedGate({ children }: { children: ReactNode }) {
  const sample = useIsSampleData();
  const probe = useQuery({ ...q.companySettings(), enabled: !sample });
  const suspended =
    probe.error instanceof ApiError &&
    probe.error.status === 403 &&
    probe.error.codes.includes('COMPANY_SUSPENDED');
  return suspended ? <SuspendedPage /> : <>{children}</>;
}

/** "This company is suspended" (full page, no sidebar). */
export function SuspendedPage() {
  const navigate = useNavigate();
  const { companies, currentId, open } = useCompanies();
  const others = companies.filter((c) => c.id !== currentId);
  return (
    <main
      id="main"
      className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-5 px-5 py-10"
    >
      <h1 className="text-2xl font-semibold tracking-tight">This company is suspended</h1>
      <p className="text-sm text-muted">
        The person who runs this server has suspended it, so its books can’t be opened right now. Nothing has
        been deleted. Ask them to restore it.
      </p>
      {others.length ? (
        <section aria-labelledby="other-companies">
          <h2 id="other-companies" className="text-sm font-semibold">
            Open another company
          </h2>
          <ul
            className="mt-2 divide-y divide-border rounded-md border border-border bg-surface"
            aria-label="Your other companies"
          >
            {others.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3 py-2">
                <Building2 className="size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                <Button size="sm" aria-label={`Open ${c.name}`} onClick={() => open(c.id)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div>
        <Button
          variant="secondary"
          onClick={() => {
            signOut();
            void navigate({ to: '/login' });
          }}
        >
          <LogOut /> Sign out
        </Button>
      </div>
    </main>
  );
}
