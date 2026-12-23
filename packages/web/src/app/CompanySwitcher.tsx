import { useSyncExternalStore } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2, Check, ChevronDown, Plus } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { companiesQ } from '@/data/companies';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { useSession } from '@/lib/auth/session';
import { switchCompany } from '@/lib/auth/switch-company';
import type { Organization } from '@/mocks/fixtures/company';

// Sample data: which sample company the switcher shows (both read the same sample books).
let sampleCurrent = 'demo-org';
const sampleListeners = new Set<() => void>();
const setSampleCurrent = (id: string) => {
  sampleCurrent = id;
  sampleListeners.forEach((l) => l());
};
const useSampleCurrent = () =>
  useSyncExternalStore(
    (cb) => {
      sampleListeners.add(cb);
      return () => sampleListeners.delete(cb);
    },
    () => sampleCurrent,
  );

/**
 * The user's companies, the open one and how to open another (M8 P9b, G24). Opening a company changes the
 * session's organization id (the query cache is cleared by the session listener) and goes to Home.
 */
export function useCompanies() {
  const session = useSession();
  const sample = useIsSampleData();
  const sampleId = useSampleCurrent();
  const navigate = useNavigate();
  const list = useQuery(companiesQ.list());
  const currentId = sample ? sampleId : (session?.organizationId ?? '');
  const companies = list.data ?? [];
  const current: Organization | undefined = companies.find((c) => c.id === currentId);
  // Until the list arrives, or if the open company is not in it, name it from its own settings (as in P9a).
  const settings = useQuery({ ...q.companySettings(), enabled: !sample && !current });
  const currentName = current?.name || settings.data?.name || 'Your company';
  const open = (id: string) => {
    if (id === currentId || companies.find((c) => c.id === id)?.accessDeactivated) return;
    if (sample) setSampleCurrent(id);
    else if (!switchCompany(id)) return;
    void navigate({ to: '/dashboard' });
  };
  // Add a company (design/m8-create-company.md): engine sessions only.
  const addCompany = sample ? null : () => void navigate({ to: '/companies/new' });
  return { list, companies, current, currentName, currentId, open, addCompany };
}

/** Top-bar company switcher. */
export function CompanySwitcher() {
  const { companies, currentName, currentId, open, addCompany } = useCompanies();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex min-w-0 max-w-[260px] items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover"
        aria-label={`Company: ${currentName}. Switch company`}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
          <Building2 className="size-4" />
        </span>
        <span className="truncate text-[15px] font-semibold" data-testid="company-name">
          {currentName}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={4}
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-72 max-w-[calc(100vw-0.5rem)] overflow-y-auto"
      >
        <DropdownMenuLabel>Switch company</DropdownMenuLabel>
        {companies.map((o) => (
          <DropdownMenuItem
            key={o.id}
            disabled={o.accessDeactivated}
            onSelect={() => open(o.id)}
            aria-current={o.id === currentId || undefined}
          >
            <Building2 />
            <span className="flex-1">{o.name}</span>
            {o.accessDeactivated ? <span className="text-xs text-subtle">Not available</span> : null}
            {o.id === currentId ? <Check className="!text-primary" aria-label="Open now" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {addCompany ? (
          <DropdownMenuItem onSelect={addCompany}>
            <Plus />
            Add a company…
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled title="Not available with sample data">
            <Plus />
            Add a company…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
