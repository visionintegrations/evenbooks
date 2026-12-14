import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/misc';
import { LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { reportDef } from '@/features/reports/catalog';
import { errorMessage } from '@/lib/api/errors';
import { useSession } from '@/lib/auth/session';
import { formatDate } from '@/lib/dates';
import { useCan } from '@/lib/permissions';
import {
  EMAIL_STATUS,
  RUN_STATUS,
  canManageSchedule,
  cadenceText,
  formatBytes,
  runErrorText,
  scheduleAbilities,
} from './logic';
import { RS_KEY, rsq, rss } from './queries';
import type { AttachmentFormat, ReportSchedule } from './types';

const dateOf = (ts: string | null) => (ts ? formatDate(ts.slice(0, 10)) : '');

/** Starts a browser download of a blob. */
function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reports → Email schedules (M7.4e): every report email schedule with its actions and run history. */
export function ReportSchedulesPage() {
  const abilities = scheduleAbilities(useCan());
  const session = useSession();
  const userId = session?.mode === 'demo' ? 1 : session?.userId;
  const [includeEnded, setIncludeEnded] = useState(false);
  const list = useQuery({ ...rsq.list(includeEnded), enabled: abilities.use });
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [history, setHistory] = useState<ReportSchedule | null>(null);

  const act = useMutation({
    mutationFn: async ({
      s,
      action,
    }: {
      s: ReportSchedule;
      action: 'pause' | 'resume' | 'end' | 'me' | 'all';
    }) => {
      if (action === 'pause') await rss().pause(s.id);
      else if (action === 'resume') await rss().resume(s.id);
      else if (action === 'end') await rss().end(s.id);
      else return rss().sendNow(s.id, action === 'all');
      return null;
    },
    onSuccess: async (run, { s, action }) => {
      const name = s.reportName ?? 'The report';
      if (run) {
        toast(
          run.status === 'sent'
            ? `${name} sent to ${run.recipients.join(', ')}.`
            : `${name} was not sent: ${runErrorText(run.error)}`,
          run.status === 'sent' ? undefined : 'error',
        );
      } else {
        toast(
          action === 'pause'
            ? `Schedule for ${name} paused.`
            : action === 'resume'
              ? `Schedule for ${name} resumed.`
              : `Schedule for ${name} ended.`,
        );
      }
      await qc.invalidateQueries({ queryKey: RS_KEY });
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  if (!abilities.use) {
    return (
      <div className="mx-auto max-w-[1280px] px-6 py-5">
        <h1 className="text-2xl font-semibold tracking-tight">Report email schedules</h1>
        <p className="mt-4 text-sm text-muted">Your role can’t schedule report emails.</p>
      </div>
    );
  }

  const rows = list.data ?? [];
  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <Link to="/reports" className="text-sm text-primary hover:underline">
        ← Reports
      </Link>
      <div className="mt-1 flex items-center gap-3">
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">Report email schedules</h1>
        {abilities.admin ? (
          <Button variant="ghost" onClick={() => void navigate({ to: '/settings/report-email' })}>
            Recipient domains
          </Button>
        ) : null}
        <Button variant="primary" onClick={() => void navigate({ to: '/reports/schedules/new' })}>
          New schedule
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted">
        Custom reports sent by email on a repeat, worked out fresh on each send date. Sending never changes
        your books.
      </p>
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading schedules…" />
      ) : (
        <>
          <label className="mt-4 flex items-center gap-2 text-sm">
            <Checkbox checked={includeEnded} onCheckedChange={(v) => setIncludeEnded(v === true)} />
            Include ended schedules
          </label>
          <table className="mt-3 w-full text-sm" aria-label="Report email schedules">
            <thead className="border-b border-border text-left text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Name</th>
                <th className="py-2 pr-3 font-medium">Report</th>
                <th className="py-2 pr-3 font-medium">Frequency</th>
                <th className="py-2 pr-3 font-medium">Next send</th>
                <th className="py-2 pr-3 font-medium">Last result</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted">
                    No schedules yet. Open a report and choose Schedule email, or select New schedule.
                  </td>
                </tr>
              ) : (
                rows.map((s) => {
                  const manage = canManageSchedule(s, abilities, userId);
                  const status = EMAIL_STATUS[s.emailStatus];
                  return (
                    <tr key={s.id} className="border-b border-border">
                      <td className="py-2 pr-3 font-medium">
                        {s.reportName ?? (s.reportPrivate ? 'Private report' : 'Deleted report')}
                      </td>
                      <td className="py-2 pr-3">
                        {s.reportType ? (reportDef(s.reportType)?.name ?? s.reportType) : ''}
                      </td>
                      <td className="py-2 pr-3">{cadenceText(s)}</td>
                      <td className="py-2 pr-3">
                        {s.status === 'active' && s.nextRunDate ? formatDate(s.nextRunDate) : '—'}
                      </td>
                      <td className="py-2 pr-3">
                        {s.lastStatus ? (
                          <span title={runErrorText(s.lastError) || undefined}>
                            {RUN_STATUS[s.lastStatus].label} {dateOf(s.lastRunAt)}
                            {s.lastError ? (
                              <span className="block text-xs text-danger">{runErrorText(s.lastError)}</span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-muted">Not sent yet</span>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </td>
                      <td className="py-2 text-right whitespace-nowrap">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Actions for ${s.reportName ?? 'schedule'}`}
                            >
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {manage && s.status !== 'ended' ? (
                              <DropdownMenuItem
                                onSelect={() =>
                                  void navigate({
                                    to: '/reports/schedules/$id',
                                    params: { id: String(s.id) },
                                  })
                                }
                              >
                                Edit
                              </DropdownMenuItem>
                            ) : null}
                            {manage && s.status === 'active' ? (
                              <DropdownMenuItem onSelect={() => act.mutate({ s, action: 'pause' })}>
                                Pause
                              </DropdownMenuItem>
                            ) : null}
                            {manage && s.status === 'paused' ? (
                              <DropdownMenuItem onSelect={() => act.mutate({ s, action: 'resume' })}>
                                Resume
                              </DropdownMenuItem>
                            ) : null}
                            {s.status !== 'ended' ? (
                              <DropdownMenuItem onSelect={() => act.mutate({ s, action: 'me' })}>
                                Send me a copy now
                              </DropdownMenuItem>
                            ) : null}
                            {manage && s.status !== 'ended' ? (
                              <DropdownMenuItem onSelect={() => act.mutate({ s, action: 'all' })}>
                                Send to recipients now
                              </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem onSelect={() => setHistory(s)}>
                              History and attachment
                            </DropdownMenuItem>
                            {manage && s.status !== 'ended' ? (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() => {
                                    if (
                                      window.confirm(
                                        `End the schedule for ${s.reportName ?? 'this report'}? Its history is kept.`,
                                      )
                                    )
                                      act.mutate({ s, action: 'end' });
                                  }}
                                >
                                  End schedule
                                </DropdownMenuItem>
                              </>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </>
      )}
      <Dialog open={history !== null} onOpenChange={(open) => !open && setHistory(null)}>
        {history ? <HistorySheet schedule={history} /> : null}
      </Dialog>
    </div>
  );
}

function HistorySheet({ schedule }: { schedule: ReportSchedule }) {
  const runs = useQuery(rsq.runs(schedule.id));
  const toast = useToast();
  const preview = useMutation({
    mutationFn: (format: AttachmentFormat) => rss().preview(schedule, format),
    onSuccess: (file) => download(file.blob, file.filename),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  return (
    <SheetContent title={`${schedule.reportName ?? 'Report'}: history`} className="w-[min(640px,96vw)]">
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 text-sm">
        <section>
          <h3 className="font-semibold">Attachment preview</h3>
          <p className="mt-1 text-muted">
            Download the file the next email would carry if it went out today, built with your permissions.
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={preview.isPending}
              onClick={() => preview.mutate('xlsx')}
            >
              Download XLSX
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={preview.isPending}
              onClick={() => preview.mutate('pdf')}
            >
              Download PDF
            </Button>
          </div>
        </section>
        <section>
          <h3 className="font-semibold">Recipients</h3>
          <p className="mt-1">To: {schedule.to.join(', ') || '—'}</p>
          {schedule.cc.length ? <p>Cc: {schedule.cc.join(', ')}</p> : null}
        </section>
        <section>
          <h3 className="font-semibold">Sends</h3>
          <p className="mt-1 text-xs text-muted">
            A send that fails isn’t tried again. The next email goes out on the next send date.
          </p>
          {runs.isError ? (
            <LoadError error={runs.error} onRetry={() => void runs.refetch()} />
          ) : runs.isPending ? (
            <Loading label="Loading history…" />
          ) : runs.data.length === 0 ? (
            <p className="mt-1 text-muted">Nothing has been sent yet.</p>
          ) : (
            <table className="mt-2 w-full" aria-label="Send history">
              <thead className="border-b border-border text-left text-muted">
                <tr>
                  <th className="py-1.5 pr-2 font-medium">Date</th>
                  <th className="py-1.5 pr-2 font-medium">Type</th>
                  <th className="py-1.5 pr-2 font-medium">Result</th>
                  <th className="py-1.5 pr-2 font-medium">Report dates</th>
                  <th className="py-1.5 font-medium">Sent to</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r.id} className="border-b border-border align-top">
                    <td className="py-1.5 pr-2">{r.runDate ? formatDate(r.runDate) : dateOf(r.sentAt)}</td>
                    <td className="py-1.5 pr-2">{r.kind === 'manual' ? 'Send now' : 'Scheduled'}</td>
                    <td className="py-1.5 pr-2">
                      <Badge tone={RUN_STATUS[r.status].tone}>{RUN_STATUS[r.status].label}</Badge>
                      {r.error ? (
                        <span className="block text-xs text-danger">{runErrorText(r.error)}</span>
                      ) : null}
                      {r.attachmentBytes ? (
                        <span className="block text-xs text-muted">{formatBytes(r.attachmentBytes)}</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-2">
                      {r.periodFrom && r.periodTo
                        ? `${formatDate(r.periodFrom)} – ${formatDate(r.periodTo)}`
                        : ''}
                    </td>
                    <td className="py-1.5">
                      {r.recipients.join(', ')}
                      {r.rejectedRecipients.length ? (
                        <span className="block text-xs text-danger">
                          Not sent to {r.rejectedRecipients.map((x) => x.email).join(', ')} (not allowed)
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </SheetContent>
  );
}
