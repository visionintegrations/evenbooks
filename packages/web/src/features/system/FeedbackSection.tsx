import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Loading, LoadError } from '@/components/ui/query-state';
import { listSystemFeedback, resendFeedback, type SystemFeedback } from '@/data/engine/system-admin';
import { ActionDialog } from './ActionDialog';
import {
  FEEDBACK_PAGE_SIZE,
  FEEDBACK_STATE_LABEL,
  FEEDBACK_STATE_TONE,
  adminErrorMessage,
  dateTime,
  feedbackKindLabel,
} from './system-logic';

const noRetry = { retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } as const;

export function FeedbackSection() {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['system', 'feedback', page],
    queryFn: () => listSystemFeedback(page, FEEDBACK_PAGE_SIZE),
    ...noRetry,
  });
  return (
    <section aria-labelledby="system-feedback-h" className="space-y-2">
      <h2 id="system-feedback-h" className="text-lg font-semibold">
        Feedback
      </h2>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <FeedbackList data={q.data} onPage={setPage} onReload={() => void q.refetch()} />
      )}
    </section>
  );
}

function FeedbackList({
  data,
  onPage,
  onReload,
}: {
  data: Awaited<ReturnType<typeof listSystemFeedback>>;
  onPage: (p: number) => void;
  onReload: () => void;
}) {
  const [resendingId, setResendingId] = useState<number | null>(null);
  // The dialog follows the message by id, so a reload after a refusal shows its current state and tries.
  const resending = resendingId === null ? null : (data.feedback.find((f) => f.id === resendingId) ?? null);
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return (
    <>
      {!data.sendingConfigured ? (
        <p role="status" className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm">
          Sending feedback to GitHub isn’t set up on this server, so messages are kept here and can’t be
          resent.
        </p>
      ) : null}
      {data.feedback.length === 0 ? (
        <p className="text-sm text-muted">No feedback yet.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm" aria-label="Feedback">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Received
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Message
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Status
                </th>
                <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                  Tries
                </th>
                <th scope="col" className="py-1.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border align-top">
              {data.feedback.map((f) => (
                <tr key={f.id}>
                  <td className="py-2 pr-3 whitespace-nowrap">{dateTime(f.createdAt)}</td>
                  <td className="max-w-[420px] py-2 pr-3">
                    <span className="text-xs text-muted">
                      {feedbackKindLabel(f.kind)} · {f.page} · v{f.appVersion}
                    </span>
                    <span className="block whitespace-pre-wrap break-words">{f.message}</span>
                  </td>
                  <td className="py-2 pr-3">
                    <Badge tone={FEEDBACK_STATE_TONE[f.state] ?? 'neutral'}>
                      {FEEDBACK_STATE_LABEL[f.state] ?? 'Unknown'}
                    </Badge>
                    {f.state === 'sent' && f.issueNumber !== null ? (
                      <span className="block text-xs text-muted">Issue #{f.issueNumber}</span>
                    ) : null}
                    {f.lastError && f.state !== 'sent' ? (
                      <span className="block text-xs text-muted">Last error: {f.lastError}</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{f.attempts}</td>
                  <td className="py-2 text-right">
                    {f.canResend ? (
                      <Button
                        size="sm"
                        disabled={!data.sendingConfigured}
                        aria-label={`Resend feedback ${f.id}`}
                        onClick={() => setResendingId(f.id)}
                      >
                        Resend
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 ? (
        <nav aria-label="Feedback pages" className="flex items-center gap-3 text-sm">
          <Button size="sm" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>
            Previous
          </Button>
          <span aria-live="polite">
            Page {data.page} of {pages}
          </span>
          <Button size="sm" disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>
            Next
          </Button>
        </nav>
      ) : null}
      {resendingId !== null ? (
        <ResendDialog feedback={resending} onClose={() => setResendingId(null)} onChanged={onReload} />
      ) : null}
    </>
  );
}

function ResendDialog({
  feedback,
  onClose,
  onChanged,
}: {
  feedback: SystemFeedback | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const client = useQueryClient();
  const unsure = feedback?.state === 'unknown';
  const [checked, setChecked] = useState(false);
  // A changed message needs a fresh look: the tick does not carry over.
  useEffect(() => setChecked(false), [feedback?.attempts, feedback?.state]);
  const m = useMutation({
    mutationFn: () => resendFeedback(feedback!.id, feedback!.attempts, unsure && checked),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['system', 'feedback'] });
      onClose();
    },
    // The list is out of date (changed, already sent, in progress): show the reason and refresh behind it.
    onError: () => onChanged(),
  });
  return (
    <ActionDialog
      title="Send this message to GitHub again?"
      description={unsure ? 'GitHub may already have this issue.' : undefined}
      error={m.isError ? adminErrorMessage(m.error) : null}
      confirmLabel="Resend"
      pending={m.isPending}
      canSubmit={feedback !== null && feedback.canResend && (!unsure || checked)}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      {feedback === null || !feedback.canResend ? (
        <p role="status" className="text-sm">
          This message changed since you loaded the list and can’t be sent again now. Close this and look at
          the list.
        </p>
      ) : null}
      {feedback ? (
        <p className="whitespace-pre-wrap break-words rounded-md bg-surface-2 p-2 text-sm">
          {feedback.message}
        </p>
      ) : null}
      {unsure ? (
        <div className="space-y-2 text-sm">
          <p>
            Look for this reference in the GitHub issues first:{' '}
            <strong>{feedback?.reference ?? 'none recorded'}</strong>
          </p>
          <label className="flex items-start gap-2">
            <Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} />
            <span>I looked and found no issue with that reference.</span>
          </label>
        </div>
      ) : null}
    </ActionDialog>
  );
}
