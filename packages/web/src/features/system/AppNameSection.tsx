import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { getAppNameSetting, setAppNameSetting, type AppNameSetting } from '@/data/engine/system-admin';
import { setAppName } from '@/lib/app-name';
import { ActionDialog } from './ActionDialog';
import { REASON_MAX, adminErrorMessage } from './system-logic';

const noRetry = { retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } as const;
export const APP_NAME_KEY = ['system', 'app-name'] as const;
export const APP_NAME_MAX = 40;

/** The name as it will be stored, or why it won't be accepted (the server checks again). */
export function checkAppName(value: string): string | null {
  const name = value.trim();
  if (!name) return 'Enter a name.';
  if ([...name].length > APP_NAME_MAX) return `Use at most ${APP_NAME_MAX} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name))
    return 'Use no line breaks or control characters.';
  if (/[<>]/.test(name)) return 'Use no < or > characters.';
  // Emoji and other characters outside the basic plane, and invisible or direction-changing characters.
  if (/[\u{10000}-\u{10FFFF}]/u.test(name)) return 'Use letters, numbers and common symbols only (no emoji).';
  if (/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(name))
    return 'Use no invisible or direction-changing characters.';
  return null;
}

export function AppNameSection() {
  const q = useQuery({ queryKey: APP_NAME_KEY, queryFn: getAppNameSetting, ...noRetry });
  return (
    <section aria-labelledby="system-app-name-h" className="space-y-2">
      <h2 id="system-app-name-h" className="text-lg font-semibold">
        Program name
      </h2>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <AppNamePanel value={q.data} />
      )}
    </section>
  );
}

function AppNamePanel({ value }: { value: AppNameSetting }) {
  const [draft, setDraft] = useState(value.name);
  const [dialog, setDialog] = useState<'save' | 'default' | null>(null);
  const problem = checkAppName(draft);
  const unchanged = draft.trim() === value.name;
  return (
    <div className="space-y-2 rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
      <p>
        The name shown in the app, on sign-in pages, in emails and in sign-in prompts.
        {value.isDefault
          ? ` It is the default, ${value.defaultName}.`
          : ` The default is ${value.defaultName}.`}
      </p>
      <div>
        <Label htmlFor="app-name-input">Name</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="app-name-input"
            className="max-w-xs"
            value={draft}
            maxLength={APP_NAME_MAX * 2}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button disabled={Boolean(problem) || unchanged} onClick={() => setDialog('save')}>
            Save name
          </Button>
          <Button variant="secondary" disabled={value.isDefault} onClick={() => setDialog('default')}>
            Use the default
          </Button>
        </div>
        {problem && draft !== value.name ? <p className="mt-1 text-danger">{problem}</p> : null}
      </div>
      <p className="text-muted">
        Set the name before people turn on two-step sign-in: authenticator apps keep the name they were set up
        with.
      </p>
      {dialog ? (
        <AppNameDialog
          next={dialog === 'save' ? draft.trim() : null}
          defaultName={value.defaultName}
          onDone={(saved) => setDraft(saved.name)}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

function AppNameDialog({
  next,
  defaultName,
  onDone,
  onClose,
}: {
  next: string | null;
  defaultName: string;
  onDone: (saved: AppNameSetting) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => setAppNameSetting(next, reason.trim()),
    onSuccess: (data) => {
      client.setQueryData(APP_NAME_KEY, data);
      void client.invalidateQueries({ queryKey: ['auth-meta'] });
      setAppName(data.name);
      onDone(data);
      onClose();
    },
  });
  return (
    <ActionDialog
      title={next === null ? `Use the default name, ${defaultName}?` : `Change the program name to ${next}?`}
      description="It changes at once for everyone, and in emails sent from now on."
      error={m.isError ? adminErrorMessage(m.error) : null}
      confirmLabel={next === null ? 'Use the default' : 'Save name'}
      pending={m.isPending}
      canSubmit={reason.trim().length > 0}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      <div>
        <Label htmlFor="app-name-reason">Reason (kept in the record of changes)</Label>
        <Input
          id="app-name-reason"
          value={reason}
          maxLength={REASON_MAX}
          autoFocus
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </ActionDialog>
  );
}
