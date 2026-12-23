import { Fragment, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { LoadError, Loading } from '@/components/ui/query-state';
import { listsQ } from '@/data/lists/queries';
import type { AuditLogQuery } from '@/data/lists/types';
import { membersQ } from '@/data/members/queries';
import { ApiError } from '@/lib/api/errors';
import {
  MAX_AUDIT_DEPTH,
  defaultAuditQuery,
  formatWhen,
  optionLabel,
  pageCount,
  pageSummary,
  userLabel,
} from './audit-log-model';

/**
 * Audit Log report (G28, design/m8-p9-small-items.md section 1): who did what to which record, newest first,
 * from the engine's financial audit log. Gear → Audit log and the Reports page open it.
 */
export function AuditLogReportPage() {
  const [query, setQuery] = useState<AuditLogQuery>(() => defaultAuditQuery());
  const [open, setOpen] = useState<string | null>(null);
  const logs = useQuery({ ...listsQ.auditLogs(query), placeholderData: keepPreviousData, retry: false });
  // A 403 here only hides the type and action filters; the list query shows the role notice.
  const options = useQuery({ ...listsQ.auditFilterOptions(), retry: false });
  const users = useQuery(membersQ.users());
  const set = (patch: Partial<AuditLogQuery>) => setQuery((q) => ({ ...q, ...patch, page: patch.page ?? 1 }));
  const forbidden = logs.error instanceof ApiError && logs.error.status === 403;

  return (
    <div className="mx-auto max-w-[1180px] px-6 py-5">
      <Link to="/reports" className="text-sm text-primary hover:underline">
        ← Reports
      </Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Audit Log</h1>
      <p className="mt-1 text-sm text-muted">
        Every change to your books, with who made it and when. Admins also see sign-ins and security events.
        Entries can’t be edited or removed.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3" role="search" aria-label="Audit log filters">
        <div>
          <Label htmlFor="audit-from">From</Label>
          <Input
            id="audit-from"
            type="date"
            value={query.from ?? ''}
            max={query.to}
            onChange={(e) => set({ from: e.target.value || undefined })}
          />
        </div>
        <div>
          <Label htmlFor="audit-to">To</Label>
          <Input
            id="audit-to"
            type="date"
            value={query.to ?? ''}
            min={query.from}
            onChange={(e) => set({ to: e.target.value || undefined })}
          />
        </div>
        <div>
          <Label htmlFor="audit-user">User</Label>
          <Select
            id="audit-user"
            value={query.userId === undefined ? '' : String(query.userId)}
            onChange={(e) => set({ userId: e.target.value ? Number(e.target.value) : undefined })}
          >
            <option value="">All users</option>
            {(users.data ?? [])
              .filter((u) => u.systemUserId !== null)
              .map((u) => (
                <option key={u.id} value={String(u.systemUserId)}>
                  {u.fullName || u.email}
                </option>
              ))}
          </Select>
        </div>
        {options.data ? (
          <>
            <div>
              <Label htmlFor="audit-subject">Event type</Label>
              <Select
                id="audit-subject"
                value={query.subject ?? ''}
                onChange={(e) => set({ subject: e.target.value || undefined })}
              >
                <option value="">All types</option>
                {options.data.subjects.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="audit-action">Action</Label>
              <Select
                id="audit-action"
                value={query.action ?? ''}
                onChange={(e) => set({ action: e.target.value || undefined })}
              >
                <option value="">All actions</option>
                {options.data.actions.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>
          </>
        ) : null}
      </div>

      {forbidden ? (
        <p className="mt-6 text-sm text-muted" data-testid="audit-forbidden">
          Your role can’t view the audit log. Ask an admin for access.
        </p>
      ) : logs.isError ? (
        <LoadError className="mt-6" error={logs.error} onRetry={() => void logs.refetch()} />
      ) : logs.isPending ? (
        <Loading />
      ) : (
        <>
          <table className="mt-4 w-full text-sm" aria-label="Audit log">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                <th className="w-8 py-2">
                  <span className="sr-only">Details</span>
                </th>
                <th className="py-2 font-semibold">Date and time</th>
                <th className="py-2 font-semibold">User</th>
                <th className="py-2 font-semibold">Event</th>
                <th className="py-2 font-semibold">Name</th>
                <th className="py-2 font-semibold">IP address</th>
              </tr>
            </thead>
            <tbody>
              {logs.data.rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-muted">
                    No events match these filters.
                  </td>
                </tr>
              ) : (
                logs.data.rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr className="border-b border-border align-top">
                      <td className="py-2">
                        {r.metadata ? (
                          <button
                            type="button"
                            aria-label={`Details of ${r.summary || r.subject}`}
                            aria-expanded={open === r.id}
                            className="rounded-sm p-0.5 text-muted hover:bg-surface-hover"
                            onClick={() => setOpen(open === r.id ? null : r.id)}
                          >
                            {open === r.id ? (
                              <ChevronDown className="size-4" />
                            ) : (
                              <ChevronRight className="size-4" />
                            )}
                          </button>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap py-2">{formatWhen(r.createdAt)}</td>
                      <td className="py-2">{userLabel(r)}</td>
                      <td className="py-2">
                        {optionLabel(options.data?.subjects, r.subject)}{' '}
                        {optionLabel(options.data?.actions, r.action).toLowerCase()}
                      </td>
                      <td className="py-2">{r.summary}</td>
                      <td className="break-all py-2 text-muted">{r.ip || '—'}</td>
                    </tr>
                    {open === r.id && r.metadata ? (
                      <tr className="border-b border-border bg-surface-hover/40">
                        <td />
                        <td colSpan={5} className="py-2">
                          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
                            {Object.entries(r.metadata).map(([k, v]) => (
                              <Fragment key={k}>
                                <dt className="text-muted">{optionLabel(undefined, k)}</dt>
                                <dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                              </Fragment>
                            ))}
                          </dl>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
          {logs.data.total > MAX_AUDIT_DEPTH ? (
            <p className="mt-3 text-sm text-muted" data-testid="audit-depth">
              Only the newest {MAX_AUDIT_DEPTH.toLocaleString('en-US')} events can be paged through. Narrow
              the dates to see older ones.
            </p>
          ) : null}
          <div className="mt-3 flex items-center gap-3 text-sm">
            <span className="text-muted" data-testid="audit-summary">
              {pageSummary(logs.data.page, logs.data.pageSize, logs.data.total)}
            </span>
            <Button
              size="sm"
              className="ml-auto"
              disabled={query.page <= 1}
              onClick={() => set({ page: query.page - 1 })}
            >
              Previous
            </Button>
            <Button
              size="sm"
              disabled={query.page >= pageCount(logs.data.pageSize, logs.data.total)}
              onClick={() => set({ page: query.page + 1 })}
            >
              Next
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
