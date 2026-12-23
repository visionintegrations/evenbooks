/**
 * Currencies and exchange rates (M8-FX slice 2, design/m8-fx-multi-currency.md): Gear → Lists → Currencies.
 * The company's currencies with their latest stored rate; Add currency and Remove; per currency the dated rate
 * history (`?code=EUR`) with Add, Edit and Delete. Rates stay decimal strings (`parseRate`).
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { fxQ, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Currency, ExchangeRate } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { useSettingsAccess } from '@/lib/permissions';
import {
  addableCurrencies,
  canRemoveCurrency,
  currenciesInUse,
  latestRates,
  parseRate,
  rateLabel,
  ratesFor,
  removeCurrencyMessage,
  sortCurrencies,
} from './fx-model';

const sampleNote = (sample: boolean) => (sample ? ' Sample data: nothing was sent to the server.' : '');

export function CurrenciesPage() {
  const sample = useIsSampleData();
  const fx = useQuery(fxQ.settings());
  const search = useSearch({ strict: false }) as { code?: string };
  return (
    <div className="mx-auto max-w-[1080px] space-y-4 px-6 py-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Currencies {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <p className="mt-0.5 text-sm text-muted">
          The currencies your customers, vendors and accounts can use, and the exchange rates to your home
          currency.
        </p>
      </div>
      {fx.isPending ? (
        <Loading />
      ) : fx.isError ? (
        <LoadError error={fx.error} onRetry={() => void fx.refetch()} />
      ) : !fx.data ? (
        <p role="note" className="rounded-md border border-border bg-surface-2 px-4 py-2.5 text-sm">
          This server doesn’t support multi-currency yet.
        </p>
      ) : !fx.data.enabled ? (
        <p role="note" className="rounded-md border border-border bg-surface-2 px-4 py-2.5 text-sm">
          Multi-currency is off.{' '}
          <Link to="/settings" search={{ tab: 'advanced' }} className="text-primary hover:underline">
            Turn it on in Settings → Advanced
          </Link>{' '}
          to add currencies and exchange rates.
        </p>
      ) : (
        <CurrencyList home={fx.data.baseCurrency} selected={search.code?.toUpperCase()} />
      )}
    </div>
  );
}

function CurrencyList({ home, selected }: { home: string; selected?: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const canEdit = useSettingsAccess().accounting;
  const currencies = useQuery(fxQ.currencies());
  const rates = useQuery(fxQ.rates());
  const fx = useQuery(fxQ.settings());
  const customers = useQuery(q.customers());
  const vendors = useQuery(q.vendors());
  const accounts = useQuery(q.accounts());
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const used = useMemo(
    () =>
      currenciesInUse([
        customers.data ?? [],
        vendors.data ?? [],
        accounts.data ?? [],
        (rates.data ?? []).map((r) => ({ currency: r.currencyCode })),
      ]),
    [customers.data, vendors.data, accounts.data, rates.data],
  );
  // Until the contact, account and rate lists load, nothing can be removed (the engine's delete does not check use).
  const usageKnown = Boolean(customers.data && vendors.data && accounts.data && rates.data);
  const latest = useMemo(() => latestRates(rates.data ?? []), [rates.data]);
  const list = useMemo(() => sortCurrencies(currencies.data ?? []), [currencies.data]);
  const current = selected && selected !== home ? list.find((c) => c.code === selected) : undefined;

  if (currencies.isPending) return <Loading />;
  if (currencies.isError)
    return <LoadError error={currencies.error} onRetry={() => void currencies.refetch()} />;

  const remove = async (c: Currency) => {
    setError(null);
    try {
      await ds().removeCurrency(c.code);
      await queryClient.invalidateQueries({ queryKey: ['fx'] });
      toast(`${c.code} removed.${sampleNote(sample)}`);
      if (selected === c.code) void navigate({ to: '/currencies', search: {} });
    } catch (err) {
      setError(removeCurrencyMessage(err, c.code));
    }
  };

  return (
    <>
      <div className="flex justify-end">
        {canEdit ? (
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add currency
          </Button>
        ) : null}
      </div>
      <FormAlert>{error}</FormAlert>
      <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full text-sm" aria-label="Currencies">
          <thead className="bg-surface-2 text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="h-9 px-3">Code</th>
              <th className="px-3">Name</th>
              <th className="px-3">Exchange rate</th>
              <th className="px-3">As of</th>
              <th className="w-56 px-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {list.map((c) => {
              const r = latest.get(c.code);
              return (
                <tr key={c.code} className="border-t border-border" aria-selected={c.code === current?.code}>
                  <td className="px-3 py-2 font-medium">{c.code}</td>
                  <td className="px-3">{c.name}</td>
                  <td className="num px-3">
                    {c.isHome ? 'Home currency' : r ? rateLabel(c.code, r.rate, home) : 'No rate yet'}
                  </td>
                  <td className="px-3">{r && !c.isHome ? formatDate(r.date) : ''}</td>
                  <td className="px-3 text-right">
                    {c.isHome ? null : (
                      <div className="inline-flex gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Exchange rates for ${c.code}`}
                          onClick={() => void navigate({ to: '/currencies', search: { code: c.code } })}
                        >
                          Rates
                        </Button>
                        {canEdit && usageKnown && canRemoveCurrency(c, used) ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Remove ${c.code}`}
                            onClick={() => void remove(c)}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {current ? (
        <RatesPanel
          feed={Boolean(fx.data?.feedConfigured)}
          key={current.code}
          currency={current}
          home={home}
          rates={ratesFor(rates.data ?? [], current.code)}
          canEdit={canEdit}
        />
      ) : null}
      <AddCurrencyDialog open={adding} onOpenChange={setAdding} existing={list} />
    </>
  );
}

function AddCurrencyDialog({
  open,
  onOpenChange,
  existing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existing: Currency[];
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const choices = useMemo(() => (open ? addableCurrencies(existing) : []), [open, existing]);
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setCode('');
    setError(null);
    onOpenChange(false);
  };
  const add = async () => {
    const pick = choices.find((c) => c.code === code);
    if (!pick) {
      setError('Choose a currency.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await ds().addCurrency(pick);
      await queryClient.invalidateQueries({ queryKey: ['fx'] });
      toast(`${pick.code} added.${sampleNote(sample)}`);
      close();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      {open ? (
        <DialogContent title="Add currency" className="w-[min(480px,92vw)]">
          <form
            noValidate
            aria-label="Add currency"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <Label htmlFor="fx-add-code">Currency</Label>
            <Select id="fx-add-code" value={code} onChange={(e) => setCode(e.target.value)}>
              <option value="">Choose a currency</option>
              {choices.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} - {c.name}
                </option>
              ))}
            </Select>
            <div className="mt-3">
              <FormAlert>{error}</FormAlert>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button onClick={close}>Cancel</Button>
              <Button variant="primary" type="submit" disabled={saving}>
                {saving ? 'Adding…' : 'Add'}
              </Button>
            </div>
          </form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function RatesPanel({
  currency,
  home,
  rates,
  canEdit,
  feed = false,
}: {
  currency: Currency;
  home: string;
  rates: ExchangeRate[];
  canEdit: boolean;
  /** Slice 3: the engine has a rate feed, so "Get latest rate" fills the rate field. */
  feed?: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [date, setDate] = useState(todayIso());
  const [rate, setRate] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);

  const fetchLatest = async () => {
    setError(null);
    setFetching(true);
    try {
      setRate(await ds().latestFeedRate(currency.code, home));
      setDate(todayIso());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setFetching(false);
    }
  };

  const reset = () => {
    setEditingId(null);
    setDate(todayIso());
    setRate('');
    setErrors({});
    setError(null);
  };

  const save = async () => {
    setError(null);
    const errs: Record<string, string> = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errs.date = 'Enter a date';
    const parsed = parseRate(rate);
    if ('error' in parsed) errs.rate = parsed.error;
    setErrors(errs);
    if (Object.keys(errs).length || 'error' in parsed) return;
    setSaving(true);
    try {
      await ds().saveExchangeRate(editingId, { currencyCode: currency.code, date, rate: parsed.rate });
      await queryClient.invalidateQueries({ queryKey: ['fx'] });
      toast(`Rate saved: ${rateLabel(currency.code, parsed.rate, home)}.${sampleNote(sample)}`);
      reset();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: ExchangeRate) => {
    setError(null);
    try {
      await ds().deleteExchangeRate(r.id);
      await queryClient.invalidateQueries({ queryKey: ['fx'] });
      toast(`Rate for ${formatDate(r.date)} deleted.${sampleNote(sample)}`);
      if (editingId === r.id) reset();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <section
      aria-label={`${currency.code} exchange rates`}
      className="rounded-md border border-border bg-surface"
    >
      <div className="border-b border-border px-4 py-3">
        <h2 className="font-semibold">
          {currency.code} exchange rates <span className="font-normal text-muted">({currency.name})</span>
        </h2>
        <p className="text-sm text-muted">
          How many {home} one {currency.code} is worth. A transaction uses the latest rate on or before its
          date unless you enter another one on the form.
        </p>
      </div>
      {canEdit ? (
        <form
          noValidate
          aria-label={editingId ? 'Edit rate' : 'Add rate'}
          className="flex flex-wrap items-end gap-3 border-b border-border px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div>
            <Label htmlFor="fx-rate-date">Date</Label>
            <Input
              id="fx-rate-date"
              type="date"
              value={date}
              aria-invalid={Boolean(errors.date)}
              onChange={(e) => setDate(e.target.value)}
            />
            {errors.date ? <p className="mt-1 text-xs text-danger">{errors.date}</p> : null}
          </div>
          <div>
            <Label htmlFor="fx-rate-value">
              1 {currency.code} = ? {home}
            </Label>
            <Input
              id="fx-rate-value"
              inputMode="decimal"
              className="num w-40"
              value={rate}
              aria-invalid={Boolean(errors.rate)}
              onChange={(e) => setRate(e.target.value)}
            />
            {errors.rate ? <p className="mt-1 text-xs text-danger">{errors.rate}</p> : null}
          </div>
          <div className="flex gap-2">
            {feed && !editingId ? (
              <Button onClick={() => void fetchLatest()} disabled={fetching}>
                {fetching ? 'Getting rate…' : 'Get latest rate'}
              </Button>
            ) : null}
            {editingId ? <Button onClick={reset}>Cancel</Button> : null}
            <Button variant="primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : editingId ? 'Save rate' : 'Add rate'}
            </Button>
          </div>
        </form>
      ) : null}
      <div className="px-4 pt-3">
        <FormAlert>{error}</FormAlert>
      </div>
      <table className="w-full text-sm" aria-label={`${currency.code} rates`}>
        <thead className="text-left text-xs uppercase tracking-wide text-muted">
          <tr>
            <th className="h-9 px-4">Date</th>
            <th className="px-4">Rate</th>
            <th className="px-4">Source</th>
            <th className="w-48 px-4 text-right">Action</th>
          </tr>
        </thead>
        <tbody>
          {rates.length === 0 ? (
            <tr>
              <td colSpan={4} className="px-4 py-6 text-center text-muted">
                No rates yet. Add the rate for a date above.
              </td>
            </tr>
          ) : (
            rates.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="px-4 py-2">{formatDate(r.date)}</td>
                <td className="num px-4">{rateLabel(currency.code, r.rate, home)}</td>
                <td className="px-4">{r.source === 'feed' ? 'Rate feed' : 'Entered'}</td>
                <td className="px-4 text-right">
                  {canEdit ? (
                    <div className="inline-flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Edit rate for ${formatDate(r.date)}`}
                        onClick={() => {
                          setEditingId(r.id);
                          setDate(r.date);
                          setRate(r.rate);
                          setErrors({});
                          setError(null);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete rate for ${formatDate(r.date)}`}
                        onClick={() => void remove(r)}
                      >
                        Delete
                      </Button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}
