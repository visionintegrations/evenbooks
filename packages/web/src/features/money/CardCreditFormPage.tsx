import { useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard } from 'lucide-react';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { MONEY_KEYS, mq } from '@/data/money/queries';
import { moneyDs } from '@/data/money/source';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { CategoryGrid } from '@/features/expenses/PurchaseGrids';
import { DateField, FieldError } from '@/features/expenses/purchase-form';
import { newCategoryRow, type CategoryRow } from '@/features/expenses/purchase-lines';
import { accountTree, accountTypeLabel } from '@/lib/accounts';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import {
  cardAccounts,
  cardCreditProblems,
  cardCreditTotal,
  categoryAccountAllowed,
  toCardCreditInput,
} from './card-credit-logic';
import {
  BigAmount,
  FormAlert,
  MoneyFormShell,
  NewFooter,
  ReadField,
  useClose,
  ViewFooter,
} from './MoneyFormShell';

const icon = <CreditCard className="size-5 text-primary" />;
const blankRows = () => [newCategoryRow(), newCategoryRow()];

/** New credit card credit: money a vendor put back on a credit card, split over category lines. */
export function CardCreditFormPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const close = useClose('/expenses');
  const accounts = useQuery(q.accounts());
  const vendors = useQuery(q.vendors());

  const [payeeId, setPayeeId] = useState('');
  const [cardAccountId, setCardAccountId] = useState('');
  const [creditDate, setCreditDate] = useState(todayIso());
  const [referenceNo, setReferenceNo] = useState('');
  const [rows, setRows] = useState<CategoryRow[]>(blankRows);
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const all = useMemo(() => accounts.data ?? [], [accounts.data]);
  const cardOptions = useMemo<ComboOption[]>(
    () =>
      cardAccounts(all).map((a) => ({
        value: a.id,
        label: a.name,
        sub: a.balance === null ? '' : `Balance ${formatMoney(a.balance, { symbol: true })}`,
      })),
    [all],
  );
  const categoryOptions = useMemo<ComboOption[]>(
    () =>
      accountTree(
        all.filter((a) => categoryAccountAllowed(a, cardAccountId)),
        all,
      ).map((a) => ({ value: a.id, label: a.fullName, sub: accountTypeLabel(a.accountType) })),
    [all, cardAccountId],
  );
  const total = cardCreditTotal(rows);

  const clear = () => {
    setPayeeId('');
    setReferenceNo('');
    setRows(blankRows());
    setMemo('');
    setErrors({});
    setServerError(null);
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    setServerError(null);
    const errs = cardCreditProblems({ cardAccountId, creditDate, rows });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const c = await moneyDs().saveCardCredit(
        toCardCreditInput({ cardAccountId, creditDate, rows, payeeId, referenceNo, memo }),
      );
      await Promise.all(MONEY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `Credit card credit of ${formatMoney(c.total, { symbol: true })} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      // Save and close opens the saved credit read-only (P2 has no list of these yet).
      if (action === 'close') void navigate({ to: `/credit-card-credits/${c.id}`, replace: true });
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

  const failed = accounts.error ?? vendors.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void accounts.refetch();
          void vendors.refetch();
        }}
      />
    );
  if (!accounts.data || !vendors.data) return <Loading label="Loading…" />;

  return (
    <MoneyFormShell
      title="Credit card credit"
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
            <Label htmlFor="cc-payee">Payee</Label>
            <Combobox
              id="cc-payee"
              ariaLabel="Payee"
              placeholder="Choose a vendor"
              options={vendors.data.map((v) => ({ value: v.id, label: v.displayName, sub: v.company }))}
              value={payeeId}
              onChange={setPayeeId}
              invalid={Boolean(errors.payeeId)}
            />
            <FieldError>{errors.payeeId}</FieldError>
          </div>
          <div className="w-72">
            <Label htmlFor="cc-card">Bank/Credit account</Label>
            <Combobox
              id="cc-card"
              ariaLabel="Bank/Credit account"
              placeholder="Choose a credit card"
              options={cardOptions}
              value={cardAccountId}
              onChange={setCardAccountId}
              invalid={Boolean(errors.cardAccountId)}
            />
            <FieldError>{errors.cardAccountId}</FieldError>
          </div>
        </div>
        <BigAmount label="Amount">{formatMoney(Math.max(total, 0), { symbol: true })}</BigAmount>
      </div>

      <div className="mt-4 flex flex-wrap gap-4">
        <div className="w-48">
          <Label htmlFor="cc-date">Payment date</Label>
          <DateField
            id="cc-date"
            value={creditDate}
            onChange={setCreditDate}
            invalid={Boolean(errors.creditDate)}
          />
          <FieldError>{errors.creditDate}</FieldError>
        </div>
        <div className="w-48">
          <Label htmlFor="cc-ref">Ref no.</Label>
          <Input id="cc-ref" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
        </div>
      </div>

      <div className="mt-6">
        <CategoryGrid rows={rows} onChange={setRows} accounts={categoryOptions} classes={null} />
        <FieldError>{errors.lines}</FieldError>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
        <div>
          <Label htmlFor="cc-memo">Memo</Label>
          <Textarea id="cc-memo" rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </div>
        <div>
          <div className="flex items-center justify-between border-t border-border pt-3 text-lg font-semibold">
            <span>Total</span>
            <span className="num" data-testid="cc-total">
              {formatMoney(total, { symbol: true })}
            </span>
          </div>
          <FormAlert>{serverError}</FormAlert>
        </div>
      </div>
    </MoneyFormShell>
  );
}

/** A saved credit card credit, read-only, with Void. */
export function CardCreditViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const sample = useIsSampleData();
  const close = useClose('/expenses');
  const doc = useQuery(mq.cardCredit(id));
  const accounts = useQuery(q.accounts());
  const vendors = useQuery(q.allVendors());

  const failed = doc.error ?? accounts.error ?? vendors.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void doc.refetch();
          void accounts.refetch();
          void vendors.refetch();
        }}
      />
    );
  if (!doc.data || !accounts.data || !vendors.data) return <Loading label="Loading…" />;
  const c = doc.data;
  const name = (accountId: string) => accounts.data.find((a) => a.id === accountId)?.name ?? '';
  const voided = c.status === 'voided';

  return (
    <MoneyFormShell
      title="Credit card credit"
      icon={icon}
      sample={sample}
      voided={voided}
      onClose={close}
      footer={
        <ViewFooter
          what="credit card credit"
          voided={voided}
          onClose={close}
          onVoid={() => moneyDs().voidCardCredit(c.id)}
        />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid w-full max-w-2xl grid-cols-2 gap-4 md:grid-cols-4">
          <ReadField label="Payee">
            {vendors.data.find((v) => v.id === c.payeeId)?.displayName ?? ''}
          </ReadField>
          <ReadField label="Bank/Credit account">{name(c.cardAccountId)}</ReadField>
          <ReadField label="Payment date">{formatDate(c.creditDate)}</ReadField>
          <ReadField label="Ref no.">{c.referenceNo}</ReadField>
        </div>
        <BigAmount label="Amount">
          <span data-testid="doc-amount">{formatMoney(c.total, { symbol: true })}</span>
        </BigAmount>
      </div>
      <table className="mt-6 w-full border-collapse text-sm" aria-label="Category details">
        <thead>
          <tr className="border-b border-border bg-surface-2 text-left">
            <th className="px-2 py-2 font-semibold">#</th>
            <th className="px-2 py-2 font-semibold">Category</th>
            <th className="px-2 py-2 font-semibold">Description</th>
            <th className="px-2 py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {c.lines.map((l, i) => (
            <tr key={l.id} className="border-b border-border">
              <td className="num px-2 py-2 text-muted">{i + 1}</td>
              <td className="px-2 py-2">{name(l.accountId)}</td>
              <td className="px-2 py-2">{l.description}</td>
              <td className="num px-2 py-2 text-right">{formatMoney(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-6 grid max-w-2xl grid-cols-2 gap-4">
        <ReadField label="Memo">{c.memo}</ReadField>
      </div>
    </MoneyFormShell>
  );
}
