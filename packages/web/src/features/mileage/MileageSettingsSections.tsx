/**
 * Settings → Expenses → Mileage: the standard mileage rate table (each rate in force from a date, up to four
 * decimals, kept exact) and the billable rate per mile with its income account. Rates need Mileage Manage to
 * edit; the billable settings need the accounting settings permission, as the engine checks.
 */
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { mileageQ, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { MileageRate, MileageSettings } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { useCan } from '@/lib/permissions';
import { formatRatePerMile, ratePerMileInputText } from '@/lib/scaled';
import { SectionEditor, SettingRow, SettingsSection } from '@/features/settings/SettingsSection';
import { mileageAbilities, rateTableChanges, settingsInput, type RateRow } from './mileage-logic';

export function MileageSettingsSections() {
  const can = mileageAbilities(useCan());
  const rates = useQuery({ ...mileageQ.rates(), enabled: can.view });
  const settings = useQuery({ ...mileageQ.settings(), enabled: can.view });
  const accounts = useQuery(q.accounts());
  if (!can.view) return null;
  const accountName = (id: string | null) =>
    id ? (accounts.data?.find((a) => a.id === id)?.name ?? '') : 'Not set';

  return (
    <>
      <SettingsSection
        id="expenses-mileage-rates"
        title="Mileage rates"
        read={
          rates.isError ? (
            <p className="text-sm text-danger">Mileage rates couldn’t be loaded.</p>
          ) : !rates.data ? (
            <p className="text-sm text-muted">Loading…</p>
          ) : (
            <RateTable rates={rates.data} />
          )
        }
        editor={
          can.manage && rates.data ? (close) => <RatesEditor rates={rates.data} close={close} /> : undefined
        }
      />
      <SettingsSection
        id="expenses-mileage-billable"
        title="Billable mileage"
        read={
          settings.data ? (
            <>
              <SettingRow label="Billable rate per mile">
                {settings.data.billableRatePerMile === null
                  ? 'Not set'
                  : formatRatePerMile(settings.data.billableRatePerMile)}
              </SettingRow>
              <SettingRow label="Income account">
                {accountName(settings.data.billableIncomeAccountId)}
              </SettingRow>
            </>
          ) : settings.isError ? (
            <p className="text-sm text-danger">Mileage settings couldn’t be loaded.</p>
          ) : (
            <p className="text-sm text-muted">Loading…</p>
          )
        }
        editor={
          can.editSettings && settings.data
            ? (close) => <BillableEditor settings={settings.data} close={close} />
            : undefined
        }
      />
    </>
  );
}

function RateTable({ rates }: { rates: MileageRate[] }) {
  if (!rates.length) {
    return (
      <p className="text-sm text-muted">
        No rates yet. Add the standard rate per mile and the date it starts; deductions use the rate in force
        on each trip date.
      </p>
    );
  }
  return (
    <table className="text-sm" aria-label="Mileage rates">
      <thead>
        <tr className="text-left text-xs uppercase tracking-wide text-muted">
          <th scope="col" className="py-1 pr-8 font-semibold">
            Effective from
          </th>
          <th scope="col" className="py-1 text-right font-semibold">
            Rate per mile
          </th>
        </tr>
      </thead>
      <tbody>
        {rates.map((r) => (
          <tr key={r.id}>
            <td className="num py-1 pr-8">{formatDate(r.effectiveFrom)}</td>
            <td className="num py-1 text-right">{formatRatePerMile(r.ratePerMile)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const toRows = (rates: MileageRate[]): RateRow[] =>
  rates.length
    ? rates.map((r) => ({
        id: r.id,
        effectiveFrom: r.effectiveFrom,
        ratePerMile: ratePerMileInputText(r.ratePerMile),
      }))
    : [{ effectiveFrom: '', ratePerMile: '' }];

function RatesEditor({ rates, close }: { rates: MileageRate[]; close: () => void }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<RateRow[]>(() => toRows(rates));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const setRow = (i: number, patch: Partial<RateRow>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const save = async () => {
    const { errors: errs, changes } = rateTableChanges(rates, rows);
    if (Object.keys(errs).length) return errs;
    try {
      // Deletes first, then edits, then new rates, so a date freed by one row can be taken by another.
      for (const id of changes.deletes) await ds().deleteMileageRate(id);
      for (const u of changes.updates) await ds().saveMileageRate(u.id, u);
      for (const c of changes.creates) await ds().saveMileageRate(null, c);
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['mileage'] });
    }
  };

  return (
    <SectionEditor label="Mileage rates" close={close} errors={errors} setErrors={setErrors} onSave={save}>
      <table className="text-sm" aria-label="Edit mileage rates">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-muted">
            <th scope="col" className="pb-1 pr-3 font-semibold">
              Effective from
            </th>
            <th scope="col" className="pb-1 pr-3 font-semibold">
              Rate per mile
            </th>
            <th scope="col">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? `new-${i}`} className="align-top">
              <td className="pb-2 pr-3">
                <Input
                  type="date"
                  aria-label={`Effective from, row ${i + 1}`}
                  value={r.effectiveFrom}
                  aria-invalid={Boolean(errors[`date-${i}`])}
                  onChange={(e) => setRow(i, { effectiveFrom: e.target.value })}
                />
                {errors[`date-${i}`] ? (
                  <p className="mt-1 text-xs text-danger">{errors[`date-${i}`]}</p>
                ) : null}
              </td>
              <td className="pb-2 pr-3">
                <Input
                  className="num w-32 text-right"
                  inputMode="decimal"
                  aria-label={`Rate per mile, row ${i + 1}`}
                  value={r.ratePerMile}
                  aria-invalid={Boolean(errors[`rate-${i}`])}
                  onChange={(e) => setRow(i, { ratePerMile: e.target.value })}
                />
                {errors[`rate-${i}`] ? (
                  <p className="mt-1 text-xs text-danger">{errors[`rate-${i}`]}</p>
                ) : null}
              </td>
              <td className="pb-2">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove rate, row ${i + 1}`}
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button size="sm" onClick={() => setRows((rs) => [...rs, { effectiveFrom: '', ratePerMile: '' }])}>
        <Plus className="size-3.5" /> Add rate
      </Button>
    </SectionEditor>
  );
}

function BillableEditor({ settings, close }: { settings: MileageSettings; close: () => void }) {
  const queryClient = useQueryClient();
  const accounts = useQuery(q.accounts());
  const [rate, setRate] = useState(ratePerMileInputText(settings.billableRatePerMile));
  const [accountId, setAccountId] = useState(settings.billableIncomeAccountId ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const incomeAccounts = useMemo(
    () =>
      (accounts.data ?? [])
        .filter(
          (a) =>
            (a.active || a.id === settings.billableIncomeAccountId) &&
            ['income', 'other-income'].includes(a.accountType),
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [accounts.data, settings.billableIncomeAccountId],
  );

  const save = async () => {
    const res = settingsInput({ billableRatePerMile: rate, billableIncomeAccountId: accountId });
    if (res.errors) return res.errors;
    await ds().saveMileageSettings(res.input);
    await queryClient.invalidateQueries({ queryKey: ['mileage'] });
  };

  return (
    <SectionEditor label="Billable mileage" close={close} errors={errors} setErrors={setErrors} onSave={save}>
      <p className="text-xs text-muted">
        What a customer is charged per mile for a billable trip, and the income account that amount goes to.
      </p>
      <div className="w-40">
        <Label htmlFor="mileage-billable-rate">Billable rate per mile</Label>
        <Input
          id="mileage-billable-rate"
          className="num text-right"
          inputMode="decimal"
          value={rate}
          aria-invalid={Boolean(errors.billableRatePerMile)}
          onChange={(e) => setRate(e.target.value)}
        />
        {errors.billableRatePerMile ? (
          <p className="mt-1 text-xs text-danger">{errors.billableRatePerMile}</p>
        ) : null}
      </div>
      <div className="max-w-sm">
        <Label htmlFor="mileage-income-account">Income account</Label>
        <Select id="mileage-income-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          <option value="">Not set</option>
          {incomeAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
        {errors.billableIncomeAccountId ? (
          <p className="mt-1 text-xs text-danger">{errors.billableIncomeAccountId}</p>
        ) : null}
      </div>
    </SectionEditor>
  );
}
