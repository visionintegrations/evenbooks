import { useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, CreditCard } from 'lucide-react';
import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { fxQ } from '@/data/fx-queries';
import { moneyIn } from '@/lib/fx';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { MONEY_KEYS, mq } from '@/data/money/queries';
import { moneyDs } from '@/data/money/source';
import type { TransferKind } from '@/data/money/types';
import { q } from '@/data/queries';
import type { Account } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { DateField, FieldError } from '@/features/expenses/purchase-form';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import {
  BigAmount,
  FormAlert,
  MoneyFormShell,
  NewFooter,
  ReadField,
  useClose,
  ViewFooter,
} from './MoneyFormShell';
import { toTransferInput, transferAccounts, transferCurrency, transferProblems } from './transfer-logic';

const COPY: Record<TransferKind, { title: string; what: string; base: string; icon: React.ReactNode }> = {
  transfer: {
    title: 'Transfer',
    base: '/transfers',
    what: 'transfer',
    icon: <ArrowLeftRight className="size-5 text-primary" />,
  },
  pay_down_credit_card: {
    title: 'Pay down credit card',
    base: '/pay-down-credit-card',
    what: 'credit card payment',
    icon: <CreditCard className="size-5 text-primary" />,
  },
};

const balanceText = (a: Account) =>
  a.balance === null ? '' : `Balance ${formatMoney(a.balance, { symbol: true })}`;
const options = (list: Account[]): ComboOption[] =>
  list.map((a) => ({ value: a.id, label: a.name, sub: balanceText(a) }));

function useAccountRefs() {
  const accounts = useQuery(q.accounts());
  const depositAccounts = useQuery(q.depositAccounts());
  const undepositedId = depositAccounts.data?.find((d) => d.isUndepositedFunds)?.id ?? null;
  return { accounts, depositAccounts, undepositedId };
}

export function TransferFormPage() {
  return <TransferForm kind="transfer" />;
}
export function PayDownCardFormPage() {
  return <TransferForm kind="pay_down_credit_card" />;
}

/** New Transfer, or Pay down credit card (the same engine document, narrower account pickers, no payee). */
function TransferForm({ kind }: { kind: TransferKind }) {
  const copy = COPY[kind];
  const card = kind === 'pay_down_credit_card';
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const close = useClose('/');
  const navigate = useNavigate();
  const { accounts, depositAccounts, undepositedId } = useAccountRefs();

  const [fromAccountId, setFrom] = useState('');
  const [toAccountId, setTo] = useState('');
  const [amountText, setAmountText] = useState('');
  const [date, setDate] = useState(todayIso());
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const all = useMemo(() => accounts.data ?? [], [accounts.data]);
  const fromOptions = useMemo(
    () => options(transferAccounts(all, kind, 'from', undepositedId)),
    [all, kind, undepositedId],
  );
  // The account picked on the other side is not offered again (the two must differ).
  const toOptions = useMemo(
    () => options(transferAccounts(all, kind, 'to', undepositedId).filter((a) => a.id !== fromAccountId)),
    [all, kind, undepositedId, fromAccountId],
  );
  const amount = parseMoney(amountText) ?? 0;
  // fx-3b: a foreign account on either side makes the amount that currency's and asks for a rate.
  const fxSettings = useQuery(fxQ.settings());
  const ccy = transferCurrency(
    all.find((a) => a.id === fromAccountId),
    all.find((a) => a.id === toAccountId),
    fxSettings.data?.enabled ? fxSettings.data.baseCurrency : '',
  );
  const fx = useDocumentFx({ currency: ccy.currency, date });
  const [fxShown, setFxShown] = useState(false);
  const shown = (c: number) => (fx.foreign ? moneyIn(c, fx.currency) : formatMoney(c, { symbol: true }));

  const clear = () => {
    setFrom('');
    setTo('');
    setAmountText('');
    setMemo('');
    setErrors({});
    setServerError(null);
    fx.reset();
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    setServerError(null);
    const draft = { kind, date, fromAccountId, toAccountId, amountText, memo };
    const errs = transferProblems(draft);
    if (ccy.problem) errs.toAccountId = ccy.problem;
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return;
    }
    setSaving(true);
    try {
      const t = await moneyDs().saveTransfer({ ...toTransferInput(draft), ...fx.input });
      await Promise.all(MONEY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `${card ? 'Credit card payment' : 'Transfer'} of ${shown(t.amount)} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      // Save and close opens the saved document read-only (P2 has no list of these yet).
      if (action === 'close') void navigate({ to: `${copy.base}/${t.id}`, replace: true });
      else clear();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });
  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);

  const failed = accounts.error ?? depositAccounts.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void accounts.refetch();
          void depositAccounts.refetch();
        }}
      />
    );
  if (!accounts.data || !depositAccounts.data) return <Loading label="Loading…" />;

  const fromField = (
    <div className="w-80">
      <Label htmlFor="tr-from">{card ? 'Bank account paid from' : 'Transfer funds from'}</Label>
      <Combobox
        id="tr-from"
        ariaLabel={card ? 'Bank account paid from' : 'Transfer funds from'}
        placeholder="Choose an account"
        options={fromOptions}
        value={fromAccountId}
        onChange={(v) => {
          setFrom(v);
          if (v === toAccountId) setTo('');
        }}
        invalid={Boolean(errors.fromAccountId)}
      />
      <FieldError>{errors.fromAccountId}</FieldError>
    </div>
  );
  const toField = (
    <div className="w-80">
      <Label htmlFor="tr-to">{card ? 'Which credit card' : 'Transfer funds to'}</Label>
      <Combobox
        id="tr-to"
        ariaLabel={card ? 'Which credit card' : 'Transfer funds to'}
        placeholder={card ? 'Choose a credit card' : 'Choose an account'}
        options={toOptions}
        value={toAccountId}
        onChange={setTo}
        invalid={Boolean(errors.toAccountId)}
      />
      <FieldError>{errors.toAccountId}</FieldError>
    </div>
  );
  const amountField = (
    <div className="w-48">
      <Label htmlFor="tr-amount">{card ? 'Payment amount' : 'Transfer amount'}</Label>
      <Input
        id="tr-amount"
        inputMode="decimal"
        className="num text-right"
        value={amountText}
        aria-invalid={Boolean(errors.amount)}
        onChange={(e) => setAmountText(e.target.value)}
        onBlur={() => {
          const c = parseMoney(amountText);
          if (c !== null) setAmountText(formatMoney(c));
        }}
      />
      <FieldError>{errors.amount}</FieldError>
    </div>
  );
  const dateField = (
    <div className="w-48">
      <Label htmlFor="tr-date">{card ? 'Date of payment' : 'Date'}</Label>
      <DateField id="tr-date" value={date} onChange={setDate} invalid={Boolean(errors.date)} />
      <FieldError>{errors.date}</FieldError>
    </div>
  );

  return (
    <MoneyFormShell
      title={copy.title}
      icon={copy.icon}
      sample={sample}
      onClose={close}
      onSubmit={() => void save('close')}
      footer={
        <NewFooter onCancel={close} onClear={clear} onSaveNew={() => void save('new')} saving={saving} />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex flex-col gap-4">
          {card ? (
            <>
              {toField}
              <div className="flex flex-wrap gap-4">
                {amountField}
                {dateField}
              </div>
              {fromField}
            </>
          ) : (
            <>
              {fromField}
              {toField}
              <div className="flex flex-wrap gap-4">
                {amountField}
                {dateField}
              </div>
            </>
          )}
        </div>
        <BigAmount label={card ? 'Payment amount' : 'Amount'}>{shown(Math.max(amount, 0))}</BigAmount>
      </div>
      <ForeignCurrencyFields fx={fx} total={Math.max(amount, 0)} showError={fxShown} className="mt-4" />
      <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
        <div>
          <Label htmlFor="tr-memo">Memo</Label>
          <Textarea id="tr-memo" rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </div>
        <FormAlert>{serverError}</FormAlert>
      </div>
    </MoneyFormShell>
  );
}

export function TransferViewPage() {
  return <TransferView kind="transfer" />;
}
export function PayDownCardViewPage() {
  return <TransferView kind="pay_down_credit_card" />;
}

/** A saved transfer or credit card payment, read-only, with Void. */
function TransferView({ kind }: { kind: TransferKind }) {
  const copy = COPY[kind];
  const card = kind === 'pay_down_credit_card';
  const { id } = useParams({ strict: false }) as { id: string };
  const sample = useIsSampleData();
  const close = useClose('/');
  const doc = useQuery(mq.transfer(id));
  const accounts = useQuery(q.accounts());

  const failed = doc.error ?? accounts.error;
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
  if (!doc.data || !accounts.data) return <Loading label="Loading…" />;
  const t = doc.data;
  const name = (accountId: string) => accounts.data.find((a) => a.id === accountId)?.name ?? '';
  const voided = t.status === 'voided';

  return (
    <MoneyFormShell
      title={copy.title}
      icon={copy.icon}
      sample={sample}
      voided={voided}
      onClose={close}
      footer={
        <ViewFooter
          what={copy.what}
          voided={voided}
          onClose={close}
          onVoid={() => moneyDs().voidTransfer(t.id)}
        />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid w-full max-w-xl grid-cols-2 gap-4">
          {card ? (
            <>
              <ReadField label="Which credit card">{name(t.toAccountId)}</ReadField>
              <ReadField label="Bank account paid from">{name(t.fromAccountId)}</ReadField>
              <ReadField label="Date of payment">{formatDate(t.date)}</ReadField>
            </>
          ) : (
            <>
              <ReadField label="Transfer funds from">{name(t.fromAccountId)}</ReadField>
              <ReadField label="Transfer funds to">{name(t.toAccountId)}</ReadField>
              <ReadField label="Date">{formatDate(t.date)}</ReadField>
            </>
          )}
          <ReadField label="Memo">{t.memo}</ReadField>
        </div>
        <BigAmount label={card ? 'Payment amount' : 'Amount'}>
          <span data-testid="doc-amount">{formatMoney(t.amount, { symbol: true })}</span>
        </BigAmount>
      </div>
      {voided ? (
        <p className="mt-4 text-sm text-muted">
          Voided: this no longer moves money between the two accounts.
        </p>
      ) : null}
    </MoneyFormShell>
  );
}
