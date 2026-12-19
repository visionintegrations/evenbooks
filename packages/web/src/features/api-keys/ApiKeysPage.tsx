/**
 * API keys (P10a, ADR-0003 G32, design/p10a-api-keys-compat.md): Gear → Your company → API keys. Administrators
 * list, create and revoke the company's keys. The screen only describes what the engine does: a key acts as the
 * person who made it and has no scopes. The engine checks `manage all` on every call.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { confirmDiscard, useSettingsDirty } from '@/features/settings/SettingsChrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { createApiKey, listApiKeys, revokeApiKey, type ApiKey } from '@/data/engine/api-keys';
import { q } from '@/data/queries';
import { errorMessage } from '@/lib/api/errors';
import { useSession } from '@/lib/auth/session';
import { canWith } from '@/lib/permissions';
import { ADMIN_ONLY_KEYS, HOW_KEYS_WORK, keyDate, keyLabel } from './api-keys-logic';
import { AppName } from '@/components/brand/AppName';

const KEYS = ['api-keys'] as const;

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="note"
      className="flex items-center gap-2 rounded-md border border-border bg-surface-2 px-4 py-2.5 text-sm"
    >
      <Info className="size-4 shrink-0 text-info" aria-hidden />
      {children}
    </p>
  );
}

export function ApiKeysPage() {
  const session = useSession();
  const role = useQuery(q.abilities());
  const isAdmin = canWith(role.data)('all', 'manage');
  const api = session?.mode === 'api';
  return (
    <div className="mx-auto max-w-[1080px] space-y-4 px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">API keys</h1>
          <p className="mt-0.5 text-sm text-muted">
            A key lets another program read and change this company’s books through the <AppName /> API.
          </p>
        </div>
        {api && isAdmin ? <CreateKey /> : null}
      </div>
      {!api ? (
        <Note>Sign in with an account to manage API keys.</Note>
      ) : role.isPending ? (
        <Loading />
      ) : !isAdmin ? (
        <Note>{ADMIN_ONLY_KEYS}</Note>
      ) : (
        <>
          <section
            aria-label="How keys work"
            className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm"
          >
            <h2 className="mb-1.5 font-semibold">How keys work</h2>
            <ul className="list-disc space-y-1 pl-5">
              {HOW_KEYS_WORK.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
          <KeyList />
        </>
      )}
    </div>
  );
}

function KeyList() {
  const keys = useQuery({ queryKey: KEYS, queryFn: listApiKeys });
  const [target, setTarget] = useState<ApiKey | null>(null);
  if (keys.isPending) return <Loading />;
  if (keys.isError) return <LoadError error={keys.error} onRetry={() => void keys.refetch()} />;
  if (keys.data.length === 0) return <p className="text-sm text-muted">No API keys yet.</p>;
  return (
    <>
      <table className="w-full text-sm" aria-label="API keys">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-1.5 pr-3 font-medium">Name</th>
            <th className="py-1.5 pr-3 font-medium">Key</th>
            <th className="py-1.5 pr-3 font-medium">Created</th>
            <th className="py-1.5 pr-3 font-medium">Expires</th>
            <th className="py-1.5" />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {keys.data.map((k) => (
            <tr key={k.id} data-testid={`api-key-${k.id}`}>
              <td className="py-2 pr-3 font-medium">{keyLabel(k)}</td>
              <td className="py-2 pr-3 font-mono text-xs">{k.token}</td>
              <td className="py-2 pr-3">{keyDate(k.createdAt, '—')}</td>
              <td className="py-2 pr-3">{keyDate(k.expiresAt, 'Never')}</td>
              <td className="py-2 text-right">
                <Button size="sm" onClick={() => setTarget(k)} aria-label={`Revoke ${keyLabel(k)}`}>
                  Revoke
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <RevokeDialog target={target} onClose={() => setTarget(null)} />
    </>
  );
}

function CreateKey() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: () => createApiKey(name),
    // The secret must not stay in the mutation cache once the dialog closes.
    gcTime: 0,
    onSuccess: (r) => {
      setSecret(r.key);
      void queryClient.invalidateQueries({ queryKey: KEYS });
    },
  });
  useSettingsDirty(open && !secret && name.trim() !== '');
  const dismiss = () => {
    if (confirmDiscard(open && !secret && name.trim() !== '')) close();
  };
  const close = () => {
    setOpen(false);
    setName('');
    setSecret(null);
    setCopied(false);
    create.reset();
  };
  const copy = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <Button variant="cta" onClick={() => setOpen(true)}>
        Create API key
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : dismiss())}>
        <DialogContent
          title={secret ? 'Copy your API key' : 'Create API key'}
          description={
            secret
              ? 'This is the only time the full key is shown.'
              : 'The key acts as you, with your role, until it is revoked.'
          }
        >
          {secret ? (
            <div className="space-y-3">
              <Label htmlFor="api-key-secret">API key</Label>
              <div className="flex gap-2">
                <Input
                  id="api-key-secret"
                  readOnly
                  value={secret}
                  className="font-mono"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</Button>
              </div>
              <p className="text-sm rounded-md bg-warning-soft px-3 py-2" role="status">
                You won’t be able to see this key again. If you lose it, revoke it and create a new one.
              </p>
              <div className="flex justify-end">
                <Button variant="primary" onClick={close}>
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <div className="space-y-1">
                <Label htmlFor="api-key-name">Name</Label>
                <Input
                  id="api-key-name"
                  value={name}
                  maxLength={255}
                  placeholder="What will use this key?"
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              {create.error ? <FormAlert>{errorMessage(create.error)}</FormAlert> : null}
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={close}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={create.isPending}>
                  Create
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function RevokeDialog({ target, onClose }: { target: ApiKey | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const revoke = useMutation({
    mutationFn: (id: number) => revokeApiKey(id),
    onSuccess: () => {
      toast('API key revoked.');
      void queryClient.invalidateQueries({ queryKey: KEYS });
      done();
    },
  });
  const done = () => {
    revoke.reset();
    onClose();
  };
  return (
    <Dialog open={target !== null} onOpenChange={(o) => (o ? null : done())}>
      <DialogContent
        title={target ? `Revoke API key ${keyLabel(target)}?` : 'Revoke API key'}
        description="Programs using this key stop working at once. This can’t be undone."
      >
        {revoke.error ? <FormAlert>{errorMessage(revoke.error)}</FormAlert> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={done}>Cancel</Button>
          <Button
            variant="danger"
            disabled={revoke.isPending}
            onClick={() => (target ? revoke.mutate(target.id) : undefined)}
          >
            Revoke key
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
