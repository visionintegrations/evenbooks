import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { useCan } from '@/lib/permissions';
import { LIMITS, normalizeDomain, saveErrorOf, scheduleAbilities, splitAddresses } from './logic';
import { RS_KEY, rsq, rss } from './queries';
import { useSettingsDirty } from '@/features/settings/SettingsChrome';

/**
 * Settings → Recipient domains (M7.4e, Decision 2): the domains outside the company that scheduled report
 * emails may go to. Empty by default, so schedules only reach the company's own users. Admins edit it;
 * everyone else who can schedule reports sees it read-only.
 */
export function RecipientDomainsPage() {
  const abilities = scheduleAbilities(useCan());
  const settings = useQuery({ ...rsq.settings(), enabled: abilities.use });
  return (
    <div className="mx-auto max-w-2xl px-6 py-5">
      <Link to="/reports/schedules" className="text-sm text-primary hover:underline">
        ← Report email schedules
      </Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Recipient domains</h1>
      <p className="mt-1 text-sm text-muted">
        Scheduled report emails can always go to people who use this company. To let them reach an outside
        firm, such as your accountant, add that firm’s email domain here. Only exact domains match: allowing
        firm.example does not allow mail.firm.example. Every change is recorded in the audit log.
      </p>
      {!abilities.use ? (
        <p className="mt-4 text-sm text-muted">Your role can’t schedule report emails.</p>
      ) : settings.isError ? (
        <LoadError className="mt-6" error={settings.error} onRetry={() => void settings.refetch()} />
      ) : settings.isPending ? (
        <Loading />
      ) : (
        <DomainEditor initial={settings.data.allowedDomains} readOnly={!abilities.admin} />
      )}
    </div>
  );
}

function DomainEditor({ initial, readOnly }: { initial: string[]; readOnly: boolean }) {
  const [domains, setDomains] = useState(initial);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const dirty = domains.join(',') !== initial.join(',');
  useSettingsDirty(dirty);

  const save = useMutation({
    mutationFn: () => rss().saveAllowedDomains(domains),
    onSuccess: async (saved) => {
      setDomains(saved);
      toast('Recipient domains saved.');
      await qc.invalidateQueries({ queryKey: RS_KEY });
    },
    onError: (err) => setError(saveErrorOf(err).message),
  });

  const add = () => {
    const next = [...domains];
    for (const raw of splitAddresses(text)) {
      const d = normalizeDomain(raw);
      if (!d) {
        setError(`“${raw}” is not a domain. Enter something like firm.example, without a name or @.`);
        return;
      }
      if (!next.includes(d)) next.push(d);
    }
    if (next.length > LIMITS.ALLOWED_DOMAINS) {
      setError(`Allow at most ${LIMITS.ALLOWED_DOMAINS} domains.`);
      return;
    }
    setError(null);
    setText('');
    setDomains(next);
  };

  return (
    <div className="mt-4 rounded-lg border border-border bg-surface p-4">
      {readOnly ? <p className="mb-3 text-sm text-muted">Only an admin can change this list.</p> : null}
      {domains.length ? (
        <ul className="divide-y divide-border text-sm" aria-label="Allowed domains">
          {domains.map((d) => (
            <li key={d} className="flex items-center justify-between py-1.5">
              {d}
              {readOnly ? null : (
                <button
                  type="button"
                  aria-label={`Remove ${d}`}
                  className="rounded-sm p-1 text-muted hover:bg-surface-hover hover:text-fg"
                  onClick={() => setDomains(domains.filter((x) => x !== d))}
                >
                  <X className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">
          No outside domains. Schedules can only email this company’s users.
        </p>
      )}
      {readOnly ? null : (
        <>
          <div className="mt-4">
            <Label htmlFor="rd-add">Add a domain</Label>
            <div className="flex gap-2">
              <Input
                id="rd-add"
                placeholder="firm.example"
                value={text}
                aria-invalid={Boolean(error)}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    add();
                  }
                }}
              />
              <Button type="button" variant="secondary" onClick={add} disabled={!text.trim()}>
                Add
              </Button>
            </div>
          </div>
          {error ? (
            <div className="mt-2">
              <FormAlert>{error}</FormAlert>
            </div>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={!dirty} onClick={() => setDomains(initial)}>
              Undo changes
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!dirty || save.isPending}
              onClick={() => save.mutate()}
            >
              Save
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
