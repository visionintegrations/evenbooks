import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { getCompanyCreation, setCompanyCreation, type CompanyCreation } from '@/data/engine/system-admin';
import { ActionDialog } from './ActionDialog';
import { REASON_MAX, adminErrorMessage } from './system-logic';

const noRetry = { retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } as const;
export const CREATION_KEY = ['system', 'company-creation'] as const;

export function CompanyCreationSection() {
  const q = useQuery({ queryKey: CREATION_KEY, queryFn: getCompanyCreation, ...noRetry });
  return (
    <section aria-labelledby="system-creation-h" className="space-y-2">
      <h2 id="system-creation-h" className="text-lg font-semibold">
        Company creation
      </h2>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <CreationPanel value={q.data} />
      )}
    </section>
  );
}

function CreationPanel({ value }: { value: CompanyCreation }) {
  const [dialog, setDialog] = useState(false);
  const closed = value.state === 'closed';
  const next = closed ? 'open' : 'closed';
  return (
    <div className="space-y-2 rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={closed ? 'warning' : 'positive'}>{closed ? 'Closed' : 'Open'}</Badge>
        <span>
          {closed
            ? 'Nobody can create a new company, by sign-up or from inside the app.'
            : 'Anyone who is allowed can create a company.'}
        </span>
        <Button className="ml-auto" disabled={value.forcedByEnv && closed} onClick={() => setDialog(true)}>
          {closed ? 'Open company creation' : 'Close company creation'}
        </Button>
      </div>
      {value.forcedByEnv ? (
        <p>
          The server settings keep it closed (SIGNUP_DISABLED=true), whatever is chosen here. Change the
          setting and restart the server to open it.
          {value.setting !== 'unknown' ? ` The choice made here is: ${value.setting}.` : ''}
        </p>
      ) : value.setting === 'unknown' ? (
        <p className="text-danger">
          The server can’t read this setting, so it refuses new companies until it can. Choosing a state here
          sets it again.
        </p>
      ) : null}
      {closed && value.hasExceptions ? (
        <p className="text-muted">
          Some emails and domains are still let in, because of the allow lists in the server settings.
        </p>
      ) : null}
      {dialog ? <CreationDialog next={next} onClose={() => setDialog(false)} /> : null}
    </div>
  );
}

function CreationDialog({ next, onClose }: { next: 'open' | 'closed'; onClose: () => void }) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => setCompanyCreation(next, reason.trim()),
    onSuccess: (data) => {
      client.setQueryData(CREATION_KEY, data);
      onClose();
    },
  });
  const verb = next === 'closed' ? 'Close' : 'Open';
  return (
    <ActionDialog
      title={`${verb} company creation?`}
      description={
        next === 'closed'
          ? 'Sign-up and “Add a company” stop at once. Existing companies and people are not affected.'
          : 'Sign-up and “Add a company” work again at once.'
      }
      error={m.isError ? adminErrorMessage(m.error) : null}
      confirmLabel={`${verb} company creation`}
      pending={m.isPending}
      canSubmit={reason.trim().length > 0}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      <div>
        <Label htmlFor="creation-reason">Reason (kept in the record of changes)</Label>
        <Input
          id="creation-reason"
          value={reason}
          maxLength={REASON_MAX}
          autoFocus
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </ActionDialog>
  );
}
