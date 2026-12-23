import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError } from '@/lib/api/errors';
import { resetMemberAccess, useMemberInactive } from '@/lib/auth/member-access';
import { signOut, useSession } from '@/lib/auth/session';
import { useCompanies } from './CompanySwitcher';

/**
 * Wraps the signed-in screens. If the open company is suspended, nothing else is shown: one plain page with
 * who to ask, the user's other companies and Sign out. The same when the company deactivated this person.
 * Everything else renders as usual (also while checking).
 */
export function SuspendedGate({ children }: { children: ReactNode }) {
  const sample = useIsSampleData();
  const probe = useQuery({ ...q.companySettings(), enabled: !sample });
  const refused = useMemberInactive(useSession()?.organizationId);
  const refusedWith = (code: string) =>
    probe.error instanceof ApiError && probe.error.status === 403 && probe.error.codes.includes(code);
  /** Access may have been restored since: forget the refusal and ask again. */
  const retry = () => {
    resetMemberAccess();
    void probe.refetch();
  };
  if (refused || refusedWith('MEMBER_INACTIVE')) return <NoAccessPage onRetry={retry} />;
  return refusedWith('COMPANY_SUSPENDED') ? <SuspendedPage /> : <>{children}</>;
}

/** "This company is suspended" (full page, no sidebar). */
export function SuspendedPage() {
  return (
    <ClosedCompanyPage title="This company is suspended">
      The person who runs this server has suspended it, so its books can’t be opened right now. Nothing has
      been deleted. Ask them to restore it.
    </ClosedCompanyPage>
  );
}

/** The open company deactivated this person (full page, no sidebar). */
function NoAccessPage({ onRetry }: { onRetry: () => void }) {
  const { current, list } = useCompanies();
  const retry = () => {
    onRetry();
    void list.refetch();
  };
  return (
    <ClosedCompanyPage
      title={`You no longer have access to ${current?.name ?? 'this company'}`}
      action={<Button onClick={retry}>Try again</Button>}
    >
      Your access was deactivated. Ask an administrator of the company if you need it again.
    </ClosedCompanyPage>
  );
}

function ClosedCompanyPage({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const { companies, currentId, open } = useCompanies();
  const others = companies.filter((c) => c.id !== currentId && !c.accessDeactivated);
  return (
    <main
      id="main"
      className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-5 px-5 py-10"
    >
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted">{children}</p>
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
      <div className="flex gap-2">
        {action}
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
