import { useSyncExternalStore } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2, Check, ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { companiesQ } from '@/data/companies';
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
  const open = (id: string) => {
    if (id === currentId) return;
    if (sample) setSampleCurrent(id);
    else if (!switchCompany(id)) return;
    void navigate({ to: '/dashboard' });
  };
  return { list, companies, current, currentId, open };
}

/** Top-bar company switcher. */
export function CompanySwitcher() {
  const { companies, current, currentId, open } = useCompanies();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex max-w-[260px] items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover"
        aria-label={`Company: ${current?.name ?? 'Your company'}. Switch company`}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
          <Building2 className="size-4" />
        </span>
        <span className="truncate text-[15px] font-semibold" data-testid="company-name">
          {current?.name ?? 'Your company'}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>Switch company</DropdownMenuLabel>
        {companies.map((o) => (
          <DropdownMenuItem
            key={o.id}
            onSelect={() => open(o.id)}
            aria-current={o.id === currentId || undefined}
          >
            <Building2 />
            <span className="flex-1">{o.name}</span>
            {o.id === currentId ? <Check className="!text-primary" aria-label="Open now" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>Add a company…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
