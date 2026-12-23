/**
 * System admin (docs/evenbooks/SYSTEM_ADMIN.md): the operator's view and switches for the installation.
 * Nothing links here. When the engine answers 404 the page shows the app's ordinary not-found screen.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { Input, Label } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import {
  getSystemStatus,
  listSystemCompanies,
  type SystemCompany,
  type SystemStatus,
} from '@/data/engine/system-admin';
import { ApiError } from '@/lib/api/errors';
import { PlaceholderPage } from '@/features/placeholder/PlaceholderPage';
import { AppNameSection } from './AppNameSection';
import { CompanyCreationSection } from './CompanyCreationSection';
import { FeedbackSection } from './FeedbackSection';
import { MailSection } from './MailSection';
import { PeopleSection } from './PeopleSection';
import { SuspendDialog } from './SuspendDialog';
import {
  PAGE_SIZE,
  STATE_LABEL,
  backupLabel,
  companyLabel,
  dateTime,
  fileSize,
  filterAndSort,
  type Sort,
  type SortKey,
} from './system-logic';

const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;
const noRetry = { retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } as const;

export function SystemPage() {
  const companies = useQuery({ queryKey: ['system', 'companies'], queryFn: listSystemCompanies, ...noRetry });
  const status = useQuery({ queryKey: ['system', 'status'], queryFn: getSystemStatus, ...noRetry });
  if (isNotFound(companies.error) || isNotFound(status.error)) return <PlaceholderPage path="/system" />;
  // Nothing page-specific shows until access is settled: one answer in, or both answers failed some other way.
  const settled = companies.isSuccess || status.isSuccess || (!companies.isPending && !status.isPending);
  if (!settled) return <div aria-hidden />;
  return (
    <div className="mx-auto max-w-[1080px] space-y-6 px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">System</h1>
      <section aria-labelledby="system-status-h" className="space-y-2">
        <h2 id="system-status-h" className="text-lg font-semibold">
          System status
        </h2>
        {status.isPending ? (
          <Loading />
        ) : status.isError ? (
          <LoadError error={status.error} onRetry={() => void status.refetch()} />
        ) : (
          <StatusPanel status={status.data} />
        )}
      </section>
      <section aria-labelledby="system-companies-h" className="space-y-2">
        <h2 id="system-companies-h" className="text-lg font-semibold">
          Companies
        </h2>
        {companies.isPending ? (
          <Loading />
        ) : companies.isError ? (
          <LoadError error={companies.error} onRetry={() => void companies.refetch()} />
        ) : (
          <CompanyTable rows={companies.data} />
        )}
      </section>
      <PeopleSection />
      <CompanyCreationSection />
      <AppNameSection />
      <FeedbackSection />
      <MailSection />
    </div>
  );
}

const MIGRATIONS = { up_to_date: 'Up to date', pending: 'Updates waiting', unknown: 'Unknown' } as const;

function StatusPanel({ status }: { status: SystemStatus }) {
  const { migrations: m, lastBackup: b } = status;
  const label = backupLabel(b);
  const bad = label === 'Failed' || label === 'Out of date';
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
      <dt className="text-muted">Version</dt>
      <dd>{status.version}</dd>
      <dt className="text-muted">Database updates</dt>
      <dd>
        {MIGRATIONS[m.state]}
        {m.state === 'pending' && m.pendingCount !== null ? ` (${m.pendingCount} waiting)` : ''}
      </dd>
      <dt className="text-muted">Last backup</dt>
      <dd>
        <span className={bad ? 'font-semibold text-danger' : undefined}>{label}</span>
        {label === 'Out of date' ? ' (last run succeeded, but over 48 hours ago)' : ''}
        {b.finishedAt ? <>, finished {dateTime(b.finishedAt, 'Unknown', true)}</> : null}
        {b.sizeBytes !== null ? <>, {fileSize(b.sizeBytes)}</> : null}
      </dd>
    </dl>
  );
}

const COLUMNS: { key: SortKey; label: string; align?: 'right' }[] = [
  { key: 'name', label: 'Company' },
  { key: 'createdAt', label: 'Created' },
  { key: 'memberCount', label: 'People', align: 'right' },
  { key: 'lastSignInAt', label: 'Last sign-in' },
  { key: 'state', label: 'State' },
];

function CompanyTable({ rows }: { rows: SystemCompany[] }) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>({ key: 'name', dir: 'asc' });
  const [page, setPage] = useState(0);
  const [action, setAction] = useState<{ company: SystemCompany; mode: 'suspend' | 'reactivate' } | null>(
    null,
  );
  // The dialog follows the company by id, so a reload shows its current name.
  const actionCompany = action ? (rows.find((r) => r.id === action.company.id) ?? action.company) : null;
  // Nothing tells us up front whether the server allows suspending; its first refusal does.
  const [suspendOff, setSuspendOff] = useState(false);
  const shown = useMemo(() => filterAndSort(rows, search, sort), [rows, search, sort]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const slice = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  if (rows.length === 0) return <p className="text-sm text-muted">No companies yet.</p>;
  const toggle = (key: SortKey) => {
    setSort((s) => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }));
    setPage(0);
  };
  return (
    <>
      <div className="max-w-xs">
        <Label htmlFor="system-company-search">Search companies</Label>
        <Input
          id="system-company-search"
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
      </div>
      {suspendOff ? (
        <p role="status" className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm">
          Suspending companies is turned off in the server settings, so it isn’t available here. Reactivating
          still works.
        </p>
      ) : null}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm" aria-label="Companies">
          <thead className="text-left text-xs text-muted">
            <tr>
              {COLUMNS.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  className={`py-1.5 pr-3 font-medium ${c.align === 'right' ? 'text-right' : ''}`}
                >
                  <button
                    type="button"
                    onClick={() => toggle(c.key)}
                    className="inline-flex items-center gap-1 rounded hover:text-fg focus-visible:outline focus-visible:outline-2"
                  >
                    {c.label}
                    {sort.key === c.key ? (
                      sort.dir === 'asc' ? (
                        <ArrowUp className="size-3" aria-hidden />
                      ) : (
                        <ArrowDown className="size-3" aria-hidden />
                      )
                    ) : null}
                  </button>
                </th>
              ))}
              <th scope="col" className="py-1.5 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {slice.map((c) => (
              <tr key={c.id}>
                <td className="py-2 pr-3 font-medium">
                  {c.name ?? 'Unknown'}
                  {c.suspension ? (
                    <span className="block text-xs font-normal text-muted">
                      Suspended {dateTime(c.suspension.suspendedAt)}: {c.suspension.reason}
                    </span>
                  ) : null}
                </td>
                <td className="py-2 pr-3">{dateTime(c.createdAt)}</td>
                <td className="py-2 pr-3 text-right tabular-nums">{c.memberCount}</td>
                <td className="py-2 pr-3">{dateTime(c.lastSignInAt, 'Never')}</td>
                <td className="py-2 pr-3">
                  {c.suspension ? (
                    <Badge tone="danger">Suspended</Badge>
                  ) : (
                    (STATE_LABEL[c.state] ?? 'Unknown')
                  )}
                </td>
                <td className="py-2 text-right">
                  {c.suspension ? (
                    <Button
                      size="sm"
                      aria-label={`Reactivate ${companyLabel(c)}`}
                      onClick={() => setAction({ company: c, mode: 'reactivate' })}
                    >
                      Reactivate
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      disabled={suspendOff}
                      aria-label={`Suspend ${companyLabel(c)}`}
                      onClick={() => setAction({ company: c, mode: 'suspend' })}
                    >
                      Suspend
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {action && actionCompany ? (
        <SuspendDialog
          company={actionCompany}
          mode={action.mode}
          onClose={() => setAction(null)}
          onSuspendOff={() => setSuspendOff(true)}
        />
      ) : null}
      {shown.length === 0 ? <p className="text-sm text-muted">No companies match that search.</p> : null}
      {pages > 1 ? (
        <nav aria-label="Companies pages" className="flex items-center gap-3 text-sm">
          <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
            Previous
          </Button>
          <span aria-live="polite">
            Page {current + 1} of {pages}
          </span>
          <Button size="sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
            Next
          </Button>
        </nav>
      ) : null}
    </>
  );
}
