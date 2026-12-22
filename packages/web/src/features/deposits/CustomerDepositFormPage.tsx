import { useEffect, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PiggyBank, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { DEPOSIT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import { useIsSampleData } from '@/data/use-sample-data';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { errorMessage } from '@/lib/api/errors';
import { applyDateKey, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import { depositProblems } from './deposit-logic';

const PAYMENT_METHODS = ['', 'Cash', 'Check', 'Credit card', 'Bank transfer'];
/** Select value for "the default Customer Deposits account, created on first save". */
const DEFAULT_LIABILITY = '';

/**
 * Receive a customer deposit / retainer (QuickBooks: money received before the work is invoiced, held in a
 * "Customer deposits" liability account until it is applied to the final invoice or refunded).
 */
export function CustomerDepositFormPage() {
  const search = useSearch({ strict: false }) as { customerId?: string };
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const customers = useQuery(q.customers());
  const depositAccounts = useQuery(q.depositAccounts());
  const accounts = useQuery(q.accounts());
  const settings = useQuery(q.customerDepositSettings());

  const [customerId, setCustomerId] = useState(search.customerId ?? '');
  const [depositDate, setDepositDate] = useState(todayIso());
  const [amountText, setAmountText] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [liabilityAccountId, setLiabilityAccountId] = useState<string | null>(null);
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Deposit to: the one last used here, else Undeposited Funds (listed first), as on Receive payment.
  useEffect(() => {
    if (!depositAccountId && depositAccounts.data?.length)
      setDepositAccountId(defaultMoneyAccount(depositAccounts.data, 'customer-deposit'));
  }, [depositAccounts.data, depositAccountId]);
  useEffect(() => {
    if (liabilityAccountId === null && settings.data)
      setLiabilityAccountId(settings.data.liabilityAccountId ?? DEFAULT_LIABILITY);
  }, [settings.data, liabilityAccountId]);

  const liabilityAccounts = (accounts.data ?? []).filter(
    (a) => a.accountType === 'other-current-liability' && a.active,
  );
  const amount = amountText.trim() ? (parseMoney(amountText) ?? -1) : 0;

  const close = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/deposits' });
  };
  const clear = () => {
    setAmountText('');
    setReferenceNo('');
    setMemo('');
    setErrors({});
    setServerError(null);
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    setServerError(null);
    const errs = depositProblems({ customerId, depositDate, depositAccountId, amount });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const d = await ds().saveCustomerDeposit({
        customerId,
        depositDate,
        amount,
        depositAccountId,
        liabilityAccountId: liabilityAccountId || null,
        referenceNo: referenceNo.trim(),
        paymentMethod,
        memo: memo.trim(),
      });
      rememberAccount('customer-deposit', depositAccountId);
      await Promise.all(DEPOSIT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `Deposit of ${formatMoney(d.amount, { symbol: true })} from ${d.customerName || 'the customer'} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (action === 'close') close();
      else {
        setCustomerId('');
        clear();
      }
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);

  const failed = customers.error ?? depositAccounts.error ?? accounts.error ?? settings.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void customers.refetch();
          void depositAccounts.refetch();
          void accounts.refetch();
          void settings.refetch();
        }}
      />
    );
  if (!customers.data || !depositAccounts.data || !accounts.data || !settings.data)
    return <Loading label="Loading…" />;

  const hasDefault = liabilityAccounts.some((a) => a.id === settings.data.liabilityAccountId);

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Customer deposit"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <PiggyBank className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">Customer deposit</h1>
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1100px] px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="w-72">
              <Label htmlFor="dep-customer">Customer</Label>
              <Combobox
                id="dep-customer"
                ariaLabel="Customer"
                placeholder="Choose a customer"
                options={customers.data
                  .filter((c) => c.active || c.id === customerId)
                  .map((c) => ({ value: c.id, label: c.displayName, sub: c.company }))}
                value={customerId}
                onChange={setCustomerId}
                invalid={Boolean(errors.customerId)}
              />
              {errors.customerId ? <p className="mt-1 text-xs text-danger">{errors.customerId}</p> : null}
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Amount received</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(Math.max(amount, 0), { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
            <div>
              <Label htmlFor="dep-date">Date received</Label>
              <Input
                id="dep-date"
                type="date"
                value={depositDate}
                aria-invalid={Boolean(errors.depositDate)}
                onChange={(e) => setDepositDate(e.target.value)}
                onKeyDown={(e) => {
                  if (e.ctrlKey || e.altKey || e.metaKey) return;
                  const next = applyDateKey(depositDate, e.key);
                  if (next) {
                    e.preventDefault();
                    setDepositDate(next);
                  }
                }}
              />
              {errors.depositDate ? <p className="mt-1 text-xs text-danger">{errors.depositDate}</p> : null}
            </div>
            <div>
              <Label htmlFor="dep-method">Payment method</Label>
              <Select
                id="dep-method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m || 'Choose a method'}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="dep-ref">Reference no.</Label>
              <Input id="dep-ref" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="dep-to">Deposit to</Label>
              <Select
                id="dep-to"
                value={depositAccountId}
                aria-invalid={Boolean(errors.depositAccountId)}
                onChange={(e) => setDepositAccountId(e.target.value)}
              >
                {depositAccounts.data.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
              {errors.depositAccountId ? (
                <p className="mt-1 text-xs text-danger">{errors.depositAccountId}</p>
              ) : null}
            </div>
            <div className="col-span-2">
              <Label htmlFor="dep-liability">Hold in account</Label>
              <Select
                id="dep-liability"
                value={liabilityAccountId ?? DEFAULT_LIABILITY}
                onChange={(e) => setLiabilityAccountId(e.target.value)}
              >
                {!hasDefault ? (
                  <option value={DEFAULT_LIABILITY}>Customer Deposits (created when you save)</option>
                ) : null}
                {liabilityAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted">
                A liability until the work is invoiced. Apply it to the final invoice, or refund what is
                unused.
              </p>
            </div>
            <div className="col-span-2">
              <Label htmlFor="dep-amount">Amount</Label>
              <Input
                id="dep-amount"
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
              {errors.amount ? <p className="mt-1 text-xs text-danger">{errors.amount}</p> : null}
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="dep-memo">Memo</Label>
              <Textarea id="dep-memo" rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} />
            </div>
            <FormAlert>{serverError}</FormAlert>
          </div>
        </div>
      </div>

      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <Button variant="footer" onClick={clear}>
          Clear
        </Button>
        <div className="ml-auto flex gap-2">
          <Button variant="footer" onClick={() => void save('new')} disabled={saving}>
            Save and new
          </Button>
          <Button variant="footer-primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save and close'}
          </Button>
        </div>
      </div>
    </form>
  );
}
