/**
 * Settings → Expenses → Billable expenses (M7-3b): the on/off switch, the default markup and the income accounts
 * the invoice lines credit.
 */
import { useSettingsAccess } from '@/lib/permissions';
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { LoadError, Loading } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account, BillableSettings } from '@/data/types';
import { formatPercentMilli, parsePercentMilli, percentToMilli } from '@/features/delayed/billable-lines';
import { SectionEditor, SettingRow, SettingsSection } from './SettingsSection';

const INCOME_TYPES = ['income', 'other-income'];

const incomeChoices = (accounts: Account[], keep: (string | null)[]) =>
  accounts
    .filter((a) => (a.active || keep.includes(a.id)) && INCOME_TYPES.includes(a.accountType))
    .sort((a, b) => a.name.localeCompare(b.name));

export function BillableSettingsSection() {
  const settings = useQuery(q.billableSettings());
  const accounts = useQuery(q.accounts());
  const { accounting } = useSettingsAccess();
  if (settings.isError) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Loading label="Loading billable expense settings…" />;
  const s = settings.data;
  const name = (id: string | null) => (id ? (accounts.data?.find((a) => a.id === id)?.name ?? '') : '');
  return (
    <SettingsSection
      id="expenses-billable"
      title="Billable expenses"
      read={
        <>
          <SettingRow label="Bill expenses on to customers">{s.enabled ? 'On' : 'Off'}</SettingRow>
          {s.enabled ? (
            <>
              <SettingRow label="Default markup">
                {formatPercentMilli(percentToMilli(s.defaultMarkupPercent))}%
              </SettingRow>
              <SettingRow label="Income account">{name(s.incomeAccountId)}</SettingRow>
              <SettingRow label="Markup income account">
                {s.markupAccountId ? name(s.markupAccountId) : 'Same as the income account'}
              </SettingRow>
            </>
          ) : null}
        </>
      }
      editor={
        accounting
          ? accounts.data
            ? (close) => <BillableEditor s={s} accounts={accounts.data} close={close} />
            : undefined
          : undefined
      }
    />
  );
}

function BillableEditor({
  s,
  accounts,
  close,
}: {
  s: BillableSettings;
  accounts: Account[];
  close: () => void;
}) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(s.enabled);
  const [markup, setMarkup] = useState(formatPercentMilli(percentToMilli(s.defaultMarkupPercent)));
  const [income, setIncome] = useState(s.incomeAccountId ?? '');
  const [markupAccount, setMarkupAccount] = useState(s.markupAccountId ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const choices = useMemo(
    () => incomeChoices(accounts, [s.incomeAccountId, s.markupAccountId]),
    [accounts, s.incomeAccountId, s.markupAccountId],
  );
  return (
    <SectionEditor
      label="Billable expenses"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        const milli = parsePercentMilli(markup);
        if (milli === null) return { markup: 'Enter a markup from 0 to 1000 %.' };
        await ds().saveBillableSettings({
          enabled,
          defaultMarkupPercent: Number(formatPercentMilli(milli)),
          incomeAccountId: income || null,
          markupAccountId: markupAccount || null,
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
          // Turning billable on can create the "Billable Expense Income" account.
          queryClient.invalidateQueries({ queryKey: ['accounts'] }),
        ]);
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={enabled}
          onCheckedChange={(v) => setEnabled(v === true)}
          aria-label="Bill expenses on to customers"
        />
        Bill expenses on to customers (Billable and Customer columns on expenses, checks and bills)
      </label>
      <div className="w-40">
        <Label htmlFor="set-billable-markup">Default markup %</Label>
        <Input
          id="set-billable-markup"
          inputMode="decimal"
          className="num text-right"
          value={markup}
          aria-invalid={errors.markup ? true : undefined}
          onChange={(e) => setMarkup(e.target.value)}
        />
        {errors.markup ? <p className="mt-1 text-xs text-danger">{errors.markup}</p> : null}
      </div>
      <div className="max-w-sm">
        <Label htmlFor="set-billable-income">Income account</Label>
        <Select id="set-billable-income" value={income} onChange={(e) => setIncome(e.target.value)}>
          <option value="">Create one when turned on</option>
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="max-w-sm">
        <Label htmlFor="set-billable-markup-account">Markup income account</Label>
        <Select
          id="set-billable-markup-account"
          value={markupAccount}
          onChange={(e) => setMarkupAccount(e.target.value)}
        >
          <option value="">Same as the income account</option>
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </div>
    </SectionEditor>
  );
}
