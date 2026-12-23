/**
 * Account and settings → Payments (M7): which payment provider is on, where online payments are deposited, the
 * methods new invoices offer, partial payments and how long shared links work. Needs the engine; sample sessions
 * see a note instead.
 */
import { useSettingsAccess } from '@/lib/permissions';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { onlinePayments, opq, type PaymentSettings } from '@/data/online-payments';
import type { Account } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';

/** Account types online payments can be deposited to (bank and other current assets such as Undeposited Funds). */
export const DEPOSIT_TYPES = ['bank', 'cash', 'other-current-asset'];

export function depositChoices(accounts: Account[], current: { id: string | null; name: string | null }) {
  const list = accounts.filter((a) => a.active && DEPOSIT_TYPES.includes(a.accountType));
  if (current.id && !list.some((a) => a.id === current.id))
    list.unshift({ id: current.id, name: current.name ?? `Account ${current.id}` } as Account);
  return list.map((a) => ({ id: a.id, name: a.name }));
}

/** Null when the link validity is fine. */
export function linkDaysError(text: string): string | null {
  if (!/^\d+$/.test(text.trim())) return 'Enter a whole number of days.';
  const n = Number(text);
  if (n < 1 || n > 365) return 'Choose between 1 and 365 days.';
  return null;
}

export const providerLabel = (p: { id: string; label: string }) =>
  p.id === 'test' ? 'Test payments (development)' : p.label;

export function PaymentsSettingsPanel() {
  const sample = useIsSampleData();
  if (sample)
    return (
      <p className="px-5 py-6 text-sm text-muted">
        Online payments need a company on the server. Sign in to a company to set them up.
      </p>
    );
  return <PaymentsSettingsLoader />;
}

function PaymentsSettingsLoader() {
  const settings = useQuery(opq.settings());
  if (settings.isError) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Loading label="Loading payment settings…" />;
  return <PaymentsSettingsForm s={settings.data} />;
}

function PaymentsSettingsForm({ s }: { s: PaymentSettings }) {
  const { company: canEdit } = useSettingsAccess();
  const accounts = useQuery(q.accounts());
  const queryClient = useQueryClient();
  const toast = useToast();
  const [depositAccountId, setDepositAccountId] = useState(s.depositAccountId ?? '');
  const [defaultCard, setDefaultCard] = useState(s.defaultCard);
  const [defaultBank, setDefaultBank] = useState(s.defaultBank);
  const [allowPartial, setAllowPartial] = useState(s.allowPartial);
  const [linkDays, setLinkDays] = useState(String(s.linkDays));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choices = depositChoices(accounts.data ?? [], { id: s.depositAccountId, name: s.depositAccountName });
  const enabledProviders = s.providers.filter((p) => p.enabled);
  const methods = new Set(enabledProviders.flatMap((p) => p.methods));

  const save = async () => {
    const daysProblem = linkDaysError(linkDays);
    if (daysProblem) {
      setError(daysProblem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onlinePayments.saveSettings({
        ...(depositAccountId ? { depositAccountId } : {}),
        defaultCard,
        defaultBank,
        allowPartial,
        linkDays: Number(linkDays),
      });
      await queryClient.invalidateQueries({ queryKey: ['online-payments'] });
      toast('Payment settings saved.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section aria-labelledby="pay-providers">
        <h2 id="pay-providers" className="text-base font-semibold">
          Payment providers
        </h2>
        <ul className="mt-2 divide-y divide-border rounded-md border border-border">
          {s.providers.length ? (
            s.providers.map((p) => (
              <li key={p.id} className="flex items-center justify-between px-3 py-2 text-sm">
                <span>{providerLabel(p)}</span>
                {p.enabled ? (
                  <Badge tone="positive">On</Badge>
                ) : (
                  <span className="text-muted">Not configured</span>
                )}
              </li>
            ))
          ) : (
            <li className="px-3 py-2 text-sm text-muted">
              No payment providers are configured on this server.
            </li>
          )}
        </ul>
        {!s.enabled ? (
          <p className="mt-2 text-xs text-muted">
            Online payments are off until the server operator configures a provider.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="pay-deposit" className="max-w-md">
        <h2 id="pay-deposit" className="text-base font-semibold">
          Deposits
        </h2>
        <Label htmlFor="pay-deposit-account">Deposit online payments to</Label>
        <Select
          id="pay-deposit-account"
          value={depositAccountId}
          onChange={(e) => setDepositAccountId(e.target.value)}
        >
          {depositAccountId ? null : <option value="">Choose an account</option>}
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </section>

      <section aria-labelledby="pay-invoices">
        <h2 id="pay-invoices" className="text-base font-semibold">
          New invoices
        </h2>
        <div className="mt-2 space-y-2 text-sm">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={defaultCard}
              onCheckedChange={(v) => setDefaultCard(v === true)}
              disabled={methods.size > 0 && !methods.has('card')}
            />
            Accept card payments
          </label>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={defaultBank}
              onCheckedChange={(v) => setDefaultBank(v === true)}
              disabled={methods.size > 0 && !methods.has('bank')}
            />
            Accept bank transfers
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={allowPartial} onCheckedChange={(v) => setAllowPartial(v === true)} />
            Let customers pay part of the balance
          </label>
        </div>
      </section>

      <section aria-labelledby="pay-links" className="max-w-xs">
        <h2 id="pay-links" className="text-base font-semibold">
          Shared links
        </h2>
        <Label htmlFor="pay-link-days">Links work for (days)</Label>
        <Input
          id="pay-link-days"
          inputMode="numeric"
          value={linkDays}
          onChange={(e) => setLinkDays(e.target.value)}
        />
      </section>

      <FormAlert>{error}</FormAlert>
      {canEdit ? (
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          Save
        </Button>
      ) : (
        <p className="text-sm text-muted">Your role can see these settings but not change them.</p>
      )}
    </div>
  );
}
