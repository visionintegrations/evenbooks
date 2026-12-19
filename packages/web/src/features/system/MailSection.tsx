import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { Badge } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Loading, LoadError } from '@/components/ui/query-state';
import { getSystemMail, sendTestMail, type SystemMail } from '@/data/engine/system-admin';
import { MAIL_FAILURE_LABEL, adminErrorMessage, dateTime } from './system-logic';

const noRetry = { retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } as const;

export function MailSection() {
  const q = useQuery({ queryKey: ['system', 'mail'], queryFn: getSystemMail, ...noRetry });
  return (
    <section aria-labelledby="system-mail-h" className="space-y-2">
      <h2 id="system-mail-h" className="text-lg font-semibold">
        Email
      </h2>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <MailPanel mail={q.data} />
      )}
    </section>
  );
}

function MailPanel({ mail }: { mail: SystemMail }) {
  const client = useQueryClient();
  // A failed test is also a new row in the failures list.
  const test = useMutation({
    mutationFn: sendTestMail,
    onSettled: () => void client.invalidateQueries({ queryKey: ['system', 'mail'] }),
  });
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
        <dt className="text-muted">Set up</dt>
        <dd>
          {mail.configured ? (
            <Badge tone="positive">Yes</Badge>
          ) : (
            <>
              <Badge tone="warning">No</Badge> Email isn’t set up on this server (MAIL_HOST is empty).
            </>
          )}
        </dd>
        {mail.configured ? (
          <>
            <dt className="text-muted">Mail server</dt>
            <dd>
              {mail.host ?? 'Unknown'}
              {mail.port !== null ? `:${mail.port}` : ''}
              {mail.secure ? ', secure connection' : ', plain connection'}
            </dd>
            <dt className="text-muted">Sends from</dt>
            <dd>{mail.fromDomain ?? 'Unknown'}</dd>
          </>
        ) : null}
      </dl>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!mail.configured || test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? 'Sending…' : 'Send a test message to me'}
        </Button>
        <span className="text-sm text-muted">Goes to your own address only. Up to three per 10 minutes.</span>
      </div>
      <div aria-live="polite" className="text-sm">
        {test.isSuccess ? (
          <p role="status" className="text-positive">
            Test message sent. Check your inbox.
          </p>
        ) : null}
        {test.isError ? (
          <p role="alert" className="text-danger">
            {adminErrorMessage(test.error)}
          </p>
        ) : null}
      </div>
      <h3 className="text-sm font-semibold">Recent failures</h3>
      {mail.failures.length === 0 ? (
        <p className="text-sm text-muted">No failed emails recorded.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm" aria-label="Recent mail failures">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  When
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  What happened
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Server answer
                </th>
                <th scope="col" className="py-1.5 font-medium">
                  To (domain)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border align-top">
              {mail.failures.map((f, i) => (
                <tr key={`${f.failedAt}-${i}`}>
                  <td className="py-2 pr-3 whitespace-nowrap">{dateTime(f.failedAt)}</td>
                  <td className="py-2 pr-3">
                    {MAIL_FAILURE_LABEL[f.errorCode] ?? 'The message couldn’t be sent.'}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">{f.smtpStatus ?? 'None'}</td>
                  <td className="py-2">{f.recipientDomain ?? 'Unknown'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
