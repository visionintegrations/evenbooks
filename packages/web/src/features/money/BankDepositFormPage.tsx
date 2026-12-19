import { useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Landmark, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { homeEquivalent } from '@/features/currencies/doc-fx';
import { moneyIn } from '@/lib/fx';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { MONEY_KEYS, mq } from '@/data/money/queries';
import { moneyDs } from '@/data/money/source';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { DateField, FieldError } from '@/features/expenses/purchase-form';
import { formatMoneyCell } from '@/features/expenses/purchase-lines';
import { accountTree, accountTypeLabel } from '@/lib/accounts';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import {
  depositProblems,
  depositTotals,
  fundsAccountAllowed,
  itemTypeLabel,
  newFundsRow,
  selectAllState,
  toDepositInput,
  toggleAll,
  type FundsRow,
} from './deposit-selection';
import {
  BigAmount,
  FormAlert,
  MoneyFormShell,
  NewFooter,
  ReadField,
  useClose,
  ViewFooter,
} from './MoneyFormShell';

const icon = <Landmark className="size-5 text-primary" />;
const PAYMENT_METHODS = ['', 'Cash', 'Check', 'Credit card', 'Bank transfer'];
const DEPOSIT_TYPES = ['bank', 'cash'];
const th = 'px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted';
const blankRows = () => [newFundsRow(), newFundsRow()];

/** Contacts a deposit line can name: customers and vendors in one picker. */
function useContacts() {
  const customers = useQuery(q.customers());
  const vendors = useQuery(q.vendors());
  const options = useMemo<ComboOption[]>(
    () => [
      ...(customers.data ?? []).map((c) => ({ value: c.id, label: c.displayName, sub: 'Customer' })),
      ...(vendors.data ?? []).map((v) => ({ value: v.id, label: v.displayName, sub: 'Vendor' })),
    ],
    [customers.data, vendors.data],
  );
  return { customers, vendors, options };
}

/**
 * New bank deposit: tick the payments waiting in Undeposited Funds, add any other money going in, take cash back
 * if some is kept, and post the total to one bank account.
 */
export function BankDepositFormPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const close = useClose('/');
  const accounts = useQuery(q.accounts());
  const depositAccounts = useQuery(q.depositAccounts());
  const waiting = useQuery(mq.undepositedItems());
  const contacts = useContacts();

  const [depositAccountId, setDepositAccountId] = useState('');
  const [depositDate, setDepositDate] = useState(todayIso());
  const [referenceNo, setReferenceNo] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<FundsRow[]>(blankRows);
  const [memo, setMemo] = useState('');
  const [cashBackAccountId, setCashBackAccountId] = useState('');
  const [cashBackMemo, setCashBackMemo] = useState('');
  const [cashBackAmount, setCashBackAmount] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const all = useMemo(() => accounts.data ?? [], [accounts.data]);
  const items = useMemo(() => waiting.data ?? [], [waiting.data]);
  const undepositedId = depositAccounts.data?.find((d) => d.isUndepositedFunds)?.id ?? null;
  const intoOptions = useMemo<ComboOption[]>(
    () =>
      all
        .filter((a) => a.active && a.id !== undepositedId && DEPOSIT_TYPES.includes(a.accountType))
        .map((a) => ({
          value: a.id,
          label: a.name,
          sub: a.balance === null ? '' : `Balance ${formatMoney(a.balance, { symbol: true })}`,
        })),
    [all, undepositedId],
  );
  const lineOptions = useMemo<ComboOption[]>(
    () =>
      accountTree(
        all.filter((a) => fundsAccountAllowed(a, depositAccountId, undepositedId)),
        all,
      ).map((a) => ({ value: a.id, label: a.fullName, sub: accountTypeLabel(a.accountType) })),
    [all, depositAccountId, undepositedId],
  );
  const totals = depositTotals(items, selected, rows, cashBackAmount);
  // fx-3b: a deposit into a foreign-currency account: added funds and cash back are in its currency and convert at
  // the deposit rate; selected payments keep their own (their amounts are home values).
  const fx = useDocumentFx({
    currency: all.find((a) => a.id === depositAccountId)?.currency,
    date: depositDate,
  });
  const [fxShown, setFxShown] = useState(false);
  const convertedHome = homeEquivalent(fx, totals.funds - totals.cashBack);
  const paymentsPicked = items.some((it) => selected.has(it.key));
  // The deposit in home currency: selected payments (home values) plus the converted lines and cash back.
  const homeDeposit = convertedHome === null ? null : totals.items + convertedHome;
  // The deposit amount as the header and Total say it. Home account: as before. Foreign account: lines and cash back
  // in its currency; with payments ticked only the home figure, because the web doesn't know a payment's foreign
  // amount (the engine's undeposited items carry home values only).
  const amount = !fx.foreign
    ? { label: 'Amount', text: formatMoney(Math.max(totals.total, 0), { symbol: true }) }
    : paymentsPicked
      ? {
          label: `Deposit in ${fx.home}`,
          text: homeDeposit === null ? '—' : moneyIn(Math.max(homeDeposit, 0), fx.home),
        }
      : { label: 'Amount', text: moneyIn(Math.max(totals.total, 0), fx.currency) };
  const allState = selectAllState(items, selected);

  const setRow = (i: number, patch: Partial<FundsRow>) => {
    const next = rows.map((r, j) => (j === i ? { ...r, ...patch } : r));
    // Typing in the last row adds a fresh one below it.
    if (i === rows.length - 1) next.push(newFundsRow());
    setRows(next);
  };
  const toggle = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  };

  const clear = () => {
    setReferenceNo('');
    setSelected(new Set());
    setRows(blankRows());
    setMemo('');
    setCashBackAccountId('');
    setCashBackMemo('');
    setCashBackAmount('');
    setErrors({});
    setServerError(null);
    fx.reset();
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    setServerError(null);
    const draft = {
      depositAccountId,
      depositDate,
      items,
      selected,
      rows,
      cashBackAccountId,
      cashBackAmount,
    };
    const errs = depositProblems(draft);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return;
    }
    setSaving(true);
    try {
      const d = await moneyDs().saveBankDeposit({
        ...toDepositInput({ ...draft, referenceNo, memo, cashBackMemo }),
        ...fx.input,
      });
      await Promise.all(MONEY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        // A foreign account's deposit total comes back in that account's currency.
        `Deposit of ${fx.foreign ? moneyIn(d.total, fx.currency) : formatMoney(d.total, { symbol: true })} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      // Save and close opens the saved deposit read-only (P2 has no list of deposits yet).
      if (action === 'close') void navigate({ to: `/bank-deposits/${d.id}`, replace: true });
      else clear();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
      // A payment someone else deposited meanwhile: refresh the list.
      void queryClient.invalidateQueries({ queryKey: ['money', 'undeposited'] });
    } finally {
      setSaving(false);
    }
  });
  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);

  const failed =
    accounts.error ??
    depositAccounts.error ??
    waiting.error ??
    contacts.customers.error ??
    contacts.vendors.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void accounts.refetch();
          void depositAccounts.refetch();
          void waiting.refetch();
          void contacts.customers.refetch();
          void contacts.vendors.refetch();
        }}
      />
    );
  if (
    !accounts.data ||
    !depositAccounts.data ||
    !waiting.data ||
    !contacts.customers.data ||
    !contacts.vendors.data
  )
    return <Loading label="Loading…" />;

  return (
    <MoneyFormShell
      title="Bank deposit"
      icon={icon}
      sample={sample}
      onClose={close}
      onSubmit={() => void save('close')}
      footer={
        <NewFooter onCancel={close} onClear={clear} onSaveNew={() => void save('new')} saving={saving} />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex flex-wrap gap-4">
          <div className="w-72">
            <Label htmlFor="bd-account">Account</Label>
            <Combobox
              id="bd-account"
              ariaLabel="Account"
              placeholder="Choose a bank account"
              options={intoOptions}
              value={depositAccountId}
              onChange={setDepositAccountId}
              invalid={Boolean(errors.depositAccountId)}
            />
            <FieldError>{errors.depositAccountId}</FieldError>
          </div>
          <div className="w-48">
            <Label htmlFor="bd-date">Date</Label>
            <DateField
              id="bd-date"
              value={depositDate}
              onChange={setDepositDate}
              invalid={Boolean(errors.depositDate)}
            />
            <FieldError>{errors.depositDate}</FieldError>
          </div>
          <div className="w-40">
            <Label htmlFor="bd-ref">Ref no.</Label>
            <Input id="bd-ref" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
          </div>
        </div>
        <BigAmount label={amount.label}>
          <span data-testid="bd-amount">{amount.text}</span>
        </BigAmount>
      </div>
      <ForeignCurrencyFields
        fx={fx}
        total={totals.funds - totals.cashBack}
        showError={fxShown}
        showHomeTotal={false}
        className="mt-4"
      >
        <p className="max-w-xs text-xs text-muted">
          Added funds and cash back are in {fx.currency} at this rate. Selected payments keep their own rate
          and show in {fx.home}.
        </p>
        <p data-testid="bd-home-total">
          Deposit in {fx.home}{' '}
          <span className="num font-medium">
            {homeDeposit === null ? '—' : moneyIn(homeDeposit, fx.home)}
          </span>
        </p>
      </ForeignCurrencyFields>

      <section className="mt-6" aria-labelledby="bd-waiting">
        <h2 id="bd-waiting" className="text-base font-semibold">
          Payments waiting to be deposited
        </h2>
        <p className="mt-0.5 text-sm text-muted">
          Money you received but have not taken to the bank yet. Tick what goes in this deposit.
        </p>
        <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
          <table
            className="w-full min-w-[720px] border-collapse text-sm"
            aria-label="Payments waiting to be deposited"
          >
            <thead>
              <tr className="border-b border-border bg-surface-2">
                <th className={`${th} w-10`}>
                  <Checkbox
                    aria-label="Select all payments"
                    checked={allState}
                    disabled={!items.length}
                    onCheckedChange={() => setSelected(toggleAll(items, selected))}
                  />
                </th>
                <th className={th}>Received from</th>
                <th className={`${th} w-32`}>Date</th>
                <th className={`${th} w-36`}>Type</th>
                <th className={`${th} w-32`}>Ref no.</th>
                <th className={`${th} w-36 text-right`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {items.length ? (
                items.map((it) => (
                  <tr key={it.key} className="border-b border-border last:border-b-0">
                    <td className="px-2 py-2">
                      <Checkbox
                        aria-label={`Deposit ${itemTypeLabel(it.type).toLowerCase()} from ${it.customerName || 'customer'} of ${formatMoney(it.amount)}`}
                        checked={selected.has(it.key)}
                        onCheckedChange={() => toggle(it.key)}
                      />
                    </td>
                    <td className="px-2 py-2">{it.customerName}</td>
                    <td className="px-2 py-2">{formatDate(it.date)}</td>
                    <td className="px-2 py-2">{itemTypeLabel(it.type)}</td>
                    <td className="px-2 py-2">{it.referenceNo || it.number}</td>
                    <td className="num px-2 py-2 text-right">{formatMoney(it.amount)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-muted">
                    Nothing is waiting to be deposited.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-2 flex items-center justify-end gap-2 text-sm text-muted">
          Selected payments total
          <span className="num font-medium text-fg" data-testid="bd-selected-total">
            {formatMoney(totals.items, { symbol: true })}
          </span>
        </div>
        <FieldError>{errors.items}</FieldError>
      </section>

      <section className="mt-6" aria-labelledby="bd-funds">
        <h2 id="bd-funds" className="text-base font-semibold">
          Add funds to this deposit
        </h2>
        <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
          <table
            className="w-full min-w-[980px] border-collapse text-sm"
            aria-label="Add funds to this deposit"
          >
            <thead>
              <tr className="border-b border-border bg-surface-2">
                <th className={`${th} w-10 text-center`}>#</th>
                <th className={`${th} w-56`}>Received from</th>
                <th className={`${th} w-60`}>Account</th>
                <th className={th}>Description</th>
                <th className={`${th} w-36`}>Payment method</th>
                <th className={`${th} w-28`}>Ref no.</th>
                <th className={`${th} w-32 text-right`}>Amount</th>
                <th className="w-10">
                  <span className="sr-only">Delete</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key} className="border-b border-border last:border-b-0">
                  <td className="num text-center text-muted">{i + 1}</td>
                  <td className="px-2 py-1">
                    <Combobox
                      ariaLabel={`Received from, line ${i + 1}`}
                      options={contacts.options}
                      value={r.receivedFromId}
                      onChange={(receivedFromId) => setRow(i, { receivedFromId })}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <Combobox
                      ariaLabel={`Account, line ${i + 1}`}
                      options={lineOptions}
                      value={r.accountId}
                      onChange={(accountId) => setRow(i, { accountId })}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Description, line ${i + 1}`}
                      value={r.description}
                      onChange={(e) => setRow(i, { description: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <Select
                      aria-label={`Payment method, line ${i + 1}`}
                      value={r.paymentMethod}
                      onChange={(e) => setRow(i, { paymentMethod: e.target.value })}
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {m || '—'}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Ref no., line ${i + 1}`}
                      value={r.referenceNo}
                      onChange={(e) => setRow(i, { referenceNo: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Amount, line ${i + 1}`}
                      inputMode="decimal"
                      className="num text-right"
                      value={r.amount}
                      onChange={(e) => setRow(i, { amount: e.target.value })}
                      onBlur={() =>
                        setRows(
                          rows.map((x, j) => (j === i ? { ...x, amount: formatMoneyCell(x.amount) } : x)),
                        )
                      }
                    />
                  </td>
                  <td className="text-center">
                    <button
                      type="button"
                      aria-label={`Delete line ${i + 1}`}
                      className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                      onClick={() => {
                        const next = rows.filter((_, j) => j !== i);
                        setRows(next.length ? next : [newFundsRow()]);
                      }}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" onClick={() => setRows([...rows, newFundsRow(), newFundsRow()])}>
            Add lines
          </Button>
          <Button size="sm" onClick={() => setRows(blankRows())}>
            Clear all lines
          </Button>
          <span className="ml-auto text-sm text-muted">
            Other funds total{' '}
            <span className="num font-medium text-fg">
              {fx.foreign ? moneyIn(totals.funds, fx.currency) : formatMoney(totals.funds, { symbol: true })}
            </span>
          </span>
        </div>
        <FieldError>{errors.lines}</FieldError>
      </section>

      <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_380px]">
        <div className="flex flex-col gap-4">
          <div>
            <Label htmlFor="bd-memo">Memo</Label>
            <Textarea id="bd-memo" rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <Label htmlFor="bd-cb-account">Cash back goes to</Label>
              <Combobox
                id="bd-cb-account"
                ariaLabel="Cash back goes to"
                placeholder="Choose an account"
                options={lineOptions}
                value={cashBackAccountId}
                onChange={setCashBackAccountId}
                invalid={Boolean(errors.cashBack)}
              />
            </div>
            <div>
              <Label htmlFor="bd-cb-memo">Cash back memo</Label>
              <Input id="bd-cb-memo" value={cashBackMemo} onChange={(e) => setCashBackMemo(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="bd-cb-amount">Cash back amount</Label>
              <Input
                id="bd-cb-amount"
                inputMode="decimal"
                className="num text-right"
                value={cashBackAmount}
                aria-invalid={Boolean(errors.cashBack)}
                onChange={(e) => setCashBackAmount(e.target.value)}
                onBlur={() => setCashBackAmount(formatMoneyCell(cashBackAmount))}
              />
            </div>
          </div>
          <FieldError>{errors.cashBack}</FieldError>
        </div>
        <div>
          <dl className="flex flex-col gap-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted">Selected payments</dt>
              <dd className="num">{formatMoney(totals.items)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Other funds</dt>
              <dd className="num">{formatMoney(totals.funds)}</dd>
            </div>
            {totals.cashBack ? (
              <div className="flex justify-between">
                <dt className="text-muted">Cash back</dt>
                <dd className="num">−{formatMoney(totals.cashBack)}</dd>
              </div>
            ) : null}
            <div className="mt-2 flex justify-between border-t border-border pt-3 text-lg font-semibold">
              <dt>{fx.foreign && paymentsPicked ? amount.label : 'Total'}</dt>
              <dd className="num" data-testid="bd-total">
                {fx.foreign ? amount.text : formatMoney(totals.total, { symbol: true })}
              </dd>
            </div>
          </dl>
          <FieldError>{errors.total}</FieldError>
          <FormAlert>{serverError}</FormAlert>
        </div>
      </div>
    </MoneyFormShell>
  );
}

/** A saved bank deposit, read-only, with Void (which puts its payments back in the waiting list). */
export function BankDepositViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const sample = useIsSampleData();
  const close = useClose('/');
  const doc = useQuery(mq.bankDeposit(id));
  const accounts = useQuery(q.accounts());
  const contacts = useContacts();

  const failed = doc.error ?? accounts.error ?? contacts.customers.error ?? contacts.vendors.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void doc.refetch();
          void accounts.refetch();
        }}
      />
    );
  if (!doc.data || !accounts.data || !contacts.customers.data || !contacts.vendors.data)
    return <Loading label="Loading…" />;
  const d = doc.data;
  const name = (accountId: string | null) => accounts.data.find((a) => a.id === accountId)?.name ?? '';
  const contact = (cid: string | null) => contacts.options.find((o) => o.value === cid)?.label ?? '';
  const voided = d.status === 'voided';

  return (
    <MoneyFormShell
      title="Bank deposit"
      icon={icon}
      sample={sample}
      voided={voided}
      onClose={close}
      footer={
        <ViewFooter
          what="deposit"
          voided={voided}
          onClose={close}
          onVoid={() => moneyDs().voidBankDeposit(d.id)}
        />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid w-full max-w-xl grid-cols-3 gap-4">
          <ReadField label="Account">{name(d.depositAccountId)}</ReadField>
          <ReadField label="Date">{formatDate(d.depositDate)}</ReadField>
          <ReadField label="Ref no.">{d.referenceNo}</ReadField>
        </div>
        <BigAmount label="Amount">
          <span data-testid="doc-amount">{formatMoney(d.total, { symbol: true })}</span>
        </BigAmount>
      </div>
      <table className="mt-6 w-full border-collapse text-sm" aria-label="Deposit lines">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th className={th}>Received from</th>
            <th className={th}>Type</th>
            <th className={th}>Account</th>
            <th className={th}>Description</th>
            <th className={th}>Payment method</th>
            <th className={th}>Ref no.</th>
            <th className={`${th} text-right`}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id} className="border-b border-border">
              <td className="px-2 py-2">{contact(l.receivedFromId)}</td>
              <td className="px-2 py-2">{itemTypeLabel(l.type)}</td>
              <td className="px-2 py-2">{name(l.accountId)}</td>
              <td className="px-2 py-2">{l.description}</td>
              <td className="px-2 py-2">{l.paymentMethod}</td>
              <td className="px-2 py-2">{l.referenceNo}</td>
              <td className="num px-2 py-2 text-right">{formatMoney(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-6 grid max-w-2xl grid-cols-2 gap-4 md:grid-cols-4">
        <ReadField label="Memo">{d.memo}</ReadField>
        {d.cashBackAmount ? (
          <>
            <ReadField label="Cash back goes to">{name(d.cashBackAccountId)}</ReadField>
            <ReadField label="Cash back memo">{d.cashBackMemo}</ReadField>
            <ReadField label="Cash back amount">{formatMoney(d.cashBackAmount)}</ReadField>
          </>
        ) : null}
      </div>
      {voided ? (
        <p className="mt-4 text-sm text-muted">
          Voided: the payments in it are back in the list waiting to be deposited.
        </p>
      ) : null}
    </MoneyFormShell>
  );
}
