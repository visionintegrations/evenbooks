/** Statement fields of the Reconcile start page, plus the optional service charge / interest earned rows. */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { bankingDs } from '@/data/banking/source';
import type { ReconcileMeta } from '@/data/banking/types';
import { q } from '@/data/queries';
import { DateField, FieldError } from '@/features/expenses/purchase-form';
import { errorMessage } from '@/lib/api/errors';
import { accountTree } from '@/lib/accounts';
import { parseMoney } from '@/lib/money';

interface Adj {
  date: string;
  amount: string;
  accountId: string;
}
import { isCard } from './reconcile-math';

type Errors = Partial<Record<'endingBalance' | 'endDate' | 'serviceCharge' | 'interest', string>>;

const CARD_CHARGE_LABEL = 'Interest or fees charged';

export function StartForm({
  accountId,
  meta,
  onStarted,
}: {
  accountId: string;
  meta: ReconcileMeta;
  onStarted: (id: string) => void;
}) {
  const accounts = useQuery(q.accounts());
  const card = isCard(meta.accountType);
  const [startDate, setStartDate] = useState(meta.suggestedStartDate);
  const [endDate, setEndDate] = useState(meta.suggestedEndDate);
  const [endingBalance, setEndingBalance] = useState('');
  const [charge, setCharge] = useState<Adj>({ date: meta.suggestedEndDate, amount: '', accountId: '' });
  const [interest, setInterest] = useState<Adj>({ date: meta.suggestedEndDate, amount: '', accountId: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const options = useMemo(() => {
    const all = accounts.data ?? [];
    const pick = (types: string[]) =>
      accountTree(
        all.filter((a) => a.active && types.includes(a.accountType)),
        all,
      );
    return {
      expense: pick(['expense', 'other-expense']),
      income: pick(['income', 'other-income']),
    };
  }, [accounts.data]);

  const start = async () => {
    const e: Errors = {};
    const ending = parseMoney(endingBalance);
    if (ending === null) e.endingBalance = 'Enter the ending balance from your statement.';
    if (!endDate) e.endDate = 'Enter the statement ending date.';
    else if (startDate && endDate < startDate)
      e.endDate = 'The ending date must be on or after the start date.';
    const sc = charge.amount.trim() ? parseMoney(charge.amount) : 0;
    const ie = interest.amount.trim() ? parseMoney(interest.amount) : 0;
    if (sc === null || sc < 0) e.serviceCharge = 'Enter a positive amount.';
    else if (sc > 0 && (!charge.accountId || !charge.date)) e.serviceCharge = 'Choose a date and an account.';
    if (ie === null || ie < 0) e.interest = 'Enter a positive amount.';
    else if (ie > 0 && (!interest.accountId || !interest.date)) e.interest = 'Choose a date and an account.';
    setErrors(e);
    if (Object.keys(e).length || ending === null) return;
    setBusy(true);
    setServerError(null);
    try {
      const ds = bankingDs();
      const id = await ds.startReconciliation({ accountId, startDate, endDate, endingBalance: ending });
      if (sc)
        await ds.addAdjustments(id, {
          date: charge.date,
          serviceCharge: sc,
          serviceChargeAccountId: charge.accountId,
          interestEarned: 0,
          interestAccountId: null,
        });
      if (ie)
        await ds.addAdjustments(id, {
          date: interest.date,
          serviceCharge: 0,
          serviceChargeAccountId: null,
          interestEarned: ie,
          interestAccountId: interest.accountId,
        });
      onStarted(id);
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mt-5 space-y-5"
      aria-label="Statement information"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">Statement details</legend>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <Label htmlFor="rec-start">Statement start date</Label>
            <DateField id="rec-start" value={startDate} onChange={setStartDate} />
          </div>
          <div>
            <Label htmlFor="rec-end">Ending date</Label>
            <DateField id="rec-end" value={endDate} onChange={setEndDate} invalid={Boolean(errors.endDate)} />
            <FieldError>{errors.endDate}</FieldError>
          </div>
          <div>
            <Label htmlFor="rec-ending-balance">Ending balance</Label>
            <Input
              id="rec-ending-balance"
              inputMode="decimal"
              value={endingBalance}
              aria-invalid={Boolean(errors.endingBalance) || undefined}
              aria-describedby={card ? 'rec-ending-hint' : undefined}
              onChange={(e) => setEndingBalance(e.target.value)}
            />
            {card ? (
              <p id="rec-ending-hint" className="mt-1 text-xs text-muted">
                Enter the amount you owe as a positive number.
              </p>
            ) : null}
            <FieldError>{errors.endingBalance}</FieldError>
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold">
          {card
            ? 'Interest or fees on this statement (optional)'
            : 'Bank fees or interest on this statement (optional)'}
        </legend>
        <AdjRow
          id="rec-charge"
          label={card ? CARD_CHARGE_LABEL : 'Service charge'}
          value={charge}
          onChange={setCharge}
          options={options.expense}
          error={errors.serviceCharge}
        />
        {/* A card charges interest, it does not pay it; one amount field avoids posting it the wrong way. */}
        {card ? null : (
          <AdjRow
            id="rec-interest"
            label="Interest earned"
            value={interest}
            onChange={setInterest}
            options={options.income}
            error={errors.interest}
          />
        )}
      </fieldset>

      <FormAlert>{serverError}</FormAlert>
      <div className="flex justify-end">
        <Button variant="primary" type="submit" disabled={busy || Boolean(meta.inProgressId)}>
          {busy ? 'Starting…' : 'Begin reconciliation'}
        </Button>
      </div>
    </form>
  );
}

function AdjRow({
  id,
  label,
  value,
  onChange,
  options,
  error,
}: {
  id: string;
  label: string;
  value: Adj;
  onChange: (v: Adj) => void;
  options: { id: string; fullName: string }[];
  error?: string;
}) {
  return (
    <div className="mb-3">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <Label htmlFor={`${id}-date`}>{label} date</Label>
          <DateField id={`${id}-date`} value={value.date} onChange={(date) => onChange({ ...value, date })} />
        </div>
        <div>
          <Label htmlFor={`${id}-amount`}>{label}</Label>
          <Input
            id={`${id}-amount`}
            inputMode="decimal"
            value={value.amount}
            aria-invalid={Boolean(error) || undefined}
            onChange={(e) => onChange({ ...value, amount: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor={`${id}-account`}>{label} account</Label>
          <Select
            id={`${id}-account`}
            value={value.accountId}
            onChange={(e) => onChange({ ...value, accountId: e.target.value })}
          >
            <option value="">Select an account</option>
            {options.map((a) => (
              <option key={a.id} value={a.id}>
                {a.fullName}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <FieldError>{error}</FieldError>
    </div>
  );
}
