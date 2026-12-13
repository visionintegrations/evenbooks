import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { accountTree, CHECK_PAYMENT_TYPES } from '@/lib/accounts';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { DateField, FieldError, FormTitleBar } from '@/features/expenses/purchase-form';
import {
  openBillsOrder,
  payBillsProblems,
  paymentLines,
  selectAll,
  toggleBill,
  totalPayment,
  type BillAllocation,
} from './pay-bills';
import { useInFlight } from '@/lib/use-in-flight';

const money = (cents: number) => formatMoney(cents);
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? NaN) : 0);

/** Pay bills (spec 3.12): payment account, payment date, open bills to tick, total payment amount. */
export function PayBillsPage() {
  const search = useSearch({ strict: false }) as { billId?: string; vendorId?: string };
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const accounts = useQuery(q.accounts());
  const open = useQuery(q.openBills());
  const prefs = useQuery(q.preferences());
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [preselect, setPreselect] = useState(search.billId);
  const [preselectVendor, setPreselectVendor] = useState(search.vendorId);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const bills = useMemo(() => [...(open.data ?? [])].sort(openBillsOrder), [open.data]);
  const payAccounts = useMemo(
    () =>
      accountTree(
        (accounts.data ?? []).filter((a) => a.active && CHECK_PAYMENT_TYPES.includes(a.accountType)),
        accounts.data ?? [],
      ),
    [accounts.data],
  );
  const payAccount = payAccounts.find((a) => a.id === paymentAccountId);

  // Default payment account: Settings → Expenses (when still active), else the first bank account.
  const prefsSettled = prefs.isFetched || prefs.isError;
  useEffect(() => {
    if (!paymentAccountId && payAccounts.length && prefsSettled) {
      const preferred = payAccounts.find((a) => a.id === prefs.data?.billPaymentAccountId);
      setPaymentAccountId(
        (preferred ?? payAccounts.find((a) => a.accountType === 'bank') ?? payAccounts[0]!).id,
      );
    }
  }, [payAccounts, paymentAccountId, prefsSettled, prefs.data]);

  // ?vendorId= (Make payment from the Vendors list): tick every open bill of that vendor.
  useEffect(() => {
    if (!preselectVendor || !open.data) return;
    setTexts(
      Object.fromEntries(
        open.data.filter((b) => b.vendorId === preselectVendor).map((b) => [b.id, money(b.balance)]),
      ),
    );
    setPreselectVendor(undefined);
  }, [open.data, preselectVendor]);

  // ?billId= (Make payment from a bill): tick that bill.
  useEffect(() => {
    if (!preselect || !open.data) return;
    const b = open.data.find((x) => x.id === preselect);
    if (b) setTexts({ [b.id]: money(b.balance) });
    setPreselect(undefined);
  }, [open.data, preselect]);

  const alloc: BillAllocation = useMemo(
    () => Object.fromEntries(bills.map((b) => [b.id, cents(texts[b.id] ?? '')])),
    [bills, texts],
  );
  const validAlloc = Object.fromEntries(Object.entries(alloc).map(([k, v]) => [k, Number.isNaN(v) ? 0 : v]));
  const total = totalPayment(validAlloc);
  const setAlloc = (a: BillAllocation) =>
    setTexts(Object.fromEntries(Object.entries(a).map(([id, c]) => [id, c ? money(c) : ''])));
  const allSelected = bills.length > 0 && bills.every((b) => (validAlloc[b.id] ?? 0) > 0);

  const close = () => {
    // Back to where the form was opened from; straight to the list when it was opened directly.
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/bills' });
  };

  const inFlight = useInFlight();
  const save = inFlight(async () => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!paymentAccountId) errs.paymentAccountId = 'Choose a payment account';
    if (!paymentDate) errs.paymentDate = 'Enter the payment date';
    const bad = bills.filter((b) => Number.isNaN(alloc[b.id]));
    const problems = bad.length
      ? bad.map((b) => `Enter a valid payment for bill ${b.billNo || b.vendorName}.`)
      : payBillsProblems(validAlloc, bills);
    if (problems.length) errs.bills = problems.join(' ');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const r = await ds().payBills({
        paymentAccountId,
        paymentDate,
        payments: paymentLines(validAlloc, bills),
      });
      await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      const paid = r.paid.reduce((s, p) => s + p.amount, 0);
      const vendorName = (id: string) => bills.find((b) => b.vendorId === id)?.vendorName ?? 'a vendor';
      if (r.failed) {
        // Keep only the failed and unpaid rows selected; the paid ones are gone from the open list.
        const paidVendors = new Set(r.paid.map((p) => p.vendorId));
        setTexts((t) =>
          Object.fromEntries(
            Object.entries(t).filter(
              ([id]) => !paidVendors.has(bills.find((b) => b.id === id)?.vendorId ?? ''),
            ),
          ),
        );
        setServerError(
          `${r.paid.length ? `Paid ${r.paid.map((p) => vendorName(p.vendorId)).join(', ')} (${formatMoney(paid, { symbol: true })}). ` : ''}Couldn’t pay ${vendorName(r.failed.vendorId)}: ${r.failed.message}`,
        );
        return;
      }
      toast(
        `${r.paid.length} ${r.paid.length === 1 ? 'bill payment' : 'bill payments'} of ${formatMoney(paid, { symbol: true })} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      close();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-close', () => void save(), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  if (accounts.isError || open.isError)
    return (
      <LoadError
        className="mt-10"
        error={accounts.error ?? open.error}
        onRetry={() => {
          void accounts.refetch();
          void open.refetch();
        }}
      />
    );
  if (!accounts.data || !open.data) return <Loading label="Loading…" />;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Pay bills"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <FormTitleBar icon={Banknote} title="Pay bills" sample={sample} onClose={close} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="pb-account">Payment account</Label>
                <Select
                  id="pb-account"
                  value={paymentAccountId}
                  aria-invalid={Boolean(errors.paymentAccountId)}
                  onChange={(e) => setPaymentAccountId(e.target.value)}
                >
                  {payAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fullName}
                    </option>
                  ))}
                </Select>
                <FieldError>{errors.paymentAccountId}</FieldError>
                {payAccount && payAccount.balance !== null ? (
                  <p className="mt-1 text-xs text-muted">
                    Balance <span className="num">{formatMoney(payAccount.balance, { symbol: true })}</span>
                  </p>
                ) : null}
              </div>
              <div className="w-44">
                <Label htmlFor="pb-date">Payment date</Label>
                <DateField
                  id="pb-date"
                  value={paymentDate}
                  invalid={Boolean(errors.paymentDate)}
                  onChange={setPaymentDate}
                />
                <FieldError>{errors.paymentDate}</FieldError>
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Total payment amount</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(total, { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-6 overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full min-w-[820px] border-collapse text-sm" aria-label="Open bills">
              <thead>
                <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="h-9 w-10 pl-3">
                    <Checkbox
                      aria-label="Select all bills"
                      checked={allSelected}
                      onCheckedChange={(c) => setAlloc(selectAll(bills, c === true))}
                    />
                  </th>
                  <th className="px-2">Payee</th>
                  <th className="px-2">Ref no.</th>
                  <th className="px-2">Due date</th>
                  <th className="px-2 text-right">Open balance</th>
                  <th className="w-40 px-2 text-right">Payment</th>
                </tr>
              </thead>
              <tbody>
                {bills.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-muted">
                      No open bills. Bills you enter show here until they are paid.
                    </td>
                  </tr>
                ) : (
                  bills.map((b) => {
                    const label = b.billNo || `from ${b.vendorName}`;
                    return (
                      <tr key={b.id} className="border-b border-border last:border-b-0">
                        <td className="pl-3">
                          <Checkbox
                            aria-label={`Pay bill ${label}`}
                            checked={(validAlloc[b.id] ?? 0) > 0}
                            onCheckedChange={(c) => setAlloc(toggleBill(validAlloc, b, c === true))}
                          />
                        </td>
                        <td className="px-2 py-1.5">{b.vendorName}</td>
                        <td className="px-2">{b.billNo}</td>
                        <td className={`num px-2 ${b.dueDate < todayIso() ? 'text-danger' : ''}`}>
                          {formatDate(b.dueDate)}
                        </td>
                        <td className="num px-2 text-right">{money(b.balance)}</td>
                        <td className="px-2 py-1">
                          <Input
                            aria-label={`Payment for bill ${label}`}
                            inputMode="decimal"
                            className="num h-8 text-right"
                            value={texts[b.id] ?? ''}
                            onChange={(e) => setTexts({ ...texts, [b.id]: e.target.value })}
                            onBlur={() => {
                              const c = parseMoney(texts[b.id] ?? '');
                              if (c !== null) setTexts({ ...texts, [b.id]: money(c) });
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <FieldError>{errors.bills}</FieldError>
          <div className="mt-4 max-w-xl">
            <FormAlert>{serverError}</FormAlert>
          </div>
        </div>
      </div>
      <div className="flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <Button variant="footer" onClick={() => setTexts({})}>
          Clear payment
        </Button>
        <div className="ml-auto">
          <Button variant="footer-primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save and close'}
          </Button>
        </div>
      </div>
    </form>
  );
}
