import { useCallback, useMemo, useState } from 'react';
import { DEPOSIT_LIST_LIMIT } from '@/data/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { DEPOSIT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { CustomerDeposit, CustomerDepositStatus } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useInFlight } from '@/lib/use-in-flight';
import { autoApply, type Allocation } from '@/features/payments/payment-allocation';
import { useWriteLock } from '@/lib/write-lock';
import { applyProblems, depositStatusLabel, refundProblems } from './deposit-logic';

const money = (c: number) => formatMoney(c, { symbol: true });
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? -1) : 0);

const TONE: Record<CustomerDepositStatus, 'warning' | 'info' | 'positive' | 'neutral'> = {
  open: 'warning',
  partially_applied: 'info',
  closed: 'positive',
  voided: 'neutral',
};

type Dialogs = { kind: 'apply' | 'refund' | 'details'; deposit: CustomerDeposit } | null;

/** Customer deposits (Sales & Get Paid → Deposits): retainers held as a liability until applied or refunded. */
export function CustomerDepositsPage() {
  const locked = useWriteLock();
  const deposits = useQuery(q.customerDeposits());
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [showVoided, setShowVoided] = useState(false);

  const all = useMemo(() => deposits.data ?? [], [deposits.data]);
  const rows = useMemo(() => all.filter((d) => showVoided || d.status !== 'voided'), [all, showVoided]);
  const [columnFiltered, setColumnFiltered] = useState(false);
  const onFilteredIds = useCallback((ids: string[] | null) => setColumnFiltered(ids !== null), []);
  const unused = all.filter((d) => d.status !== 'voided').reduce((s, d) => s + d.remaining, 0);

  const columns = useMemo<ColumnDef<CustomerDeposit, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (d) => d.depositDate,
        cell: ({ row: { original: d } }) => <span className="num">{formatDate(d.depositDate)}</span>,
      },
      { id: 'ref', header: 'Ref no.', accessorFn: (d) => d.referenceNo },
      { id: 'customer', header: 'Customer', accessorFn: (d) => d.customerName },
      {
        id: 'amount',
        header: 'Amount',
        accessorFn: (d) => d.amount,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: d } }) => <Money>{money(d.amount)}</Money>,
      },
      {
        id: 'applied',
        header: 'Applied',
        accessorFn: (d) => d.applied,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: d } }) => <Money>{money(d.applied)}</Money>,
      },
      {
        id: 'refunded',
        header: 'Refunded',
        accessorFn: (d) => d.refunded,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: d } }) => <Money>{money(d.refunded)}</Money>,
      },
      {
        id: 'remaining',
        header: 'Unused',
        accessorFn: (d) => d.remaining,
        // A voided deposit shows a dash, so no amount range matches it.
        meta: {
          filterValue: (d) => (d.status === 'voided' ? null : d.remaining),
          align: 'right',
          width: '130px',
        },
        cell: ({ row: { original: d } }) => <Money>{d.status === 'voided' ? '—' : money(d.remaining)}</Money>,
      },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (d) => depositStatusLabel(d.status),
        cell: ({ row: { original: d } }) => (
          <Badge tone={TONE[d.status]}>{depositStatusLabel(d.status)}</Badge>
        ),
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '170px' },
        cell: ({ row: { original: d } }) => (
          <div className="inline-flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
            {d.status !== 'voided' && d.remaining > 0 ? (
              <button
                hidden={locked}
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={() => setDialog({ kind: 'apply', deposit: d })}
              >
                Apply to invoice
              </button>
            ) : (
              <button
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={() => setDialog({ kind: 'details', deposit: d })}
              >
                View
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                aria-label={`More actions for deposit ${d.referenceNo || d.id}`}
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setDialog({ kind: 'details', deposit: d })}>
                  View details
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={d.status === 'voided' || d.remaining <= 0}
                  onSelect={() => setDialog({ kind: 'refund', deposit: d })}
                >
                  Refund unused amount
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [locked],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Customer deposits {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <Button variant="primary" onClick={() => void navigate({ to: '/deposits/new' })}>
          Receive deposit
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted">
        Retainers and deposits received before the work is invoiced. They are held as a liability until you
        apply them to an invoice or refund them.
      </p>

      {deposits.isError ? (
        <LoadError className="mt-6" error={deposits.error} onRetry={() => void deposits.refetch()} />
      ) : deposits.isPending ? (
        <Loading label="Loading deposits…" />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-4">
            <div className="rounded-md border border-border bg-surface px-4 py-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Unused deposits</p>
              <p className="num text-xl font-semibold" data-testid="unused-deposits">
                {money(unused)}
              </p>
              {columnFiltered ? (
                <p className="text-xs text-muted">
                  All deposits, not only the rows matching the column filters
                </p>
              ) : null}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
              Show voided
            </label>
          </div>
          <div className="mt-3">
            {all.length === 0 ? (
              <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
                <p className="font-medium">No customer deposits yet</p>
                <p className="mt-1 text-sm text-muted">
                  Record a retainer or deposit when a customer pays before you invoice.
                </p>
                <Button
                  variant="primary"
                  className="mt-4"
                  onClick={() => void navigate({ to: '/deposits/new' })}
                >
                  Receive deposit
                </Button>
              </div>
            ) : (
              <DataTable
                onFilteredIds={onFilteredIds}
                ariaLabel="Customer deposits"
                caps={[{ loaded: deposits.data?.length ?? 0, cap: DEPOSIT_LIST_LIMIT, noun: 'deposits' }]}
                data={rows}
                columns={columns}
                getRowId={(d) => d.id}
                onRowClick={(d) => setDialog({ kind: 'details', deposit: d })}
                emptyMessage="No deposits match this view."
              />
            )}
          </div>
        </>
      )}

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        {dialog?.kind === 'apply' ? (
          <ApplyDepositDialog deposit={dialog.deposit} onDone={() => setDialog(null)} />
        ) : dialog?.kind === 'refund' ? (
          <RefundDepositDialog deposit={dialog.deposit} onDone={() => setDialog(null)} />
        ) : dialog?.kind === 'details' ? (
          <DepositDetailsDialog depositId={dialog.deposit.id} fallback={dialog.deposit} />
        ) : null}
      </Dialog>
    </div>
  );
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => Promise.all(DEPOSIT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

function ApplyDepositDialog({ deposit, onDone }: { deposit: CustomerDeposit; onDone: () => void }) {
  const open = useQuery(q.openInvoices(deposit.customerId));
  const toast = useToast();
  const invalidate = useInvalidate();
  const [date, setDate] = useState(todayIso() < deposit.depositDate ? deposit.depositDate : todayIso());
  const [texts, setTexts] = useState<Record<string, string> | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const invoices = useMemo(() => open.data ?? [], [open.data]);

  // Pre-fill: the unused amount spread over the oldest invoices first (as Receive payment does).
  const shown =
    texts ??
    Object.fromEntries(
      Object.entries(autoApply(deposit.remaining, invoices)).map(([id, v]) => [id, v ? formatMoney(v) : '']),
    );
  const alloc: Allocation = Object.fromEntries(invoices.map((i) => [i.id, cents(shown[i.id] ?? '')]));
  const total = Object.values(alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);

  const inFlight = useInFlight();
  const submit = inFlight(async () => {
    setServerError(null);
    const p = applyProblems({
      remaining: deposit.remaining,
      depositDate: deposit.depositDate,
      date,
      invoices,
      alloc,
    });
    setProblems(p);
    if (p.length) return;
    try {
      await ds().applyCustomerDeposit(deposit.id, {
        date,
        entries: invoices.map((i) => ({ invoiceId: i.id, amount: alloc[i.id] ?? 0 })),
      });
      await invalidate();
      toast(`${money(total)} of the deposit applied.`);
      onDone();
    } catch (err) {
      setServerError(errorMessage(err));
    }
  });

  return (
    <DialogContent
      title="Apply deposit to invoices"
      description={`${deposit.customerName} · unused ${money(deposit.remaining)}`}
      className="w-[min(760px,94vw)]"
    >
      <div className="w-48">
        <Label htmlFor="apply-date">Date</Label>
        <Input id="apply-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      {open.isError ? (
        <LoadError className="mt-3" error={open.error} onRetry={() => void open.refetch()} />
      ) : open.isPending ? (
        <Loading label="Loading open invoices…" />
      ) : invoices.length === 0 ? (
        <p className="mt-4 rounded-md border border-border px-3 py-6 text-center text-sm text-muted">
          This customer has no open invoices. Create the final invoice first, then apply the deposit.
        </p>
      ) : (
        <table className="mt-3 w-full border-collapse text-sm" aria-label="Open invoices">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
              <th className="py-2">Invoice</th>
              <th className="px-2">Due date</th>
              <th className="px-2 text-right">Open balance</th>
              <th className="w-40 px-2 text-right">Apply</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv) => (
              <tr key={inv.id} className="border-b border-border last:border-b-0">
                <td className="py-1.5">
                  Invoice # {inv.invoiceNo} ({formatDate(inv.invoiceDate)})
                </td>
                <td className="num px-2">{formatDate(inv.dueDate)}</td>
                <td className="num px-2 text-right">{money(inv.balance)}</td>
                <td className="px-2 py-1">
                  <Input
                    aria-label={`Apply to invoice ${inv.invoiceNo}`}
                    inputMode="decimal"
                    className="num h-8 text-right"
                    value={shown[inv.id] ?? ''}
                    onChange={(e) => setTexts({ ...shown, [inv.id]: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-3 flex justify-between text-sm">
        <span>Amount to apply</span>
        <span className="num font-semibold">{money(total)}</span>
      </div>
      {problems.length ? (
        <ul className="mt-2 space-y-1 text-xs text-danger">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" onClick={() => void submit()} disabled={invoices.length === 0}>
          Apply
        </Button>
      </div>
    </DialogContent>
  );
}

function RefundDepositDialog({ deposit, onDone }: { deposit: CustomerDeposit; onDone: () => void }) {
  const accounts = useQuery(q.depositAccounts());
  const toast = useToast();
  const invalidate = useInvalidate();
  const [date, setDate] = useState(todayIso() < deposit.depositDate ? deposit.depositDate : todayIso());
  const [accountId, setAccountId] = useState('');
  const [amountText, setAmountText] = useState(formatMoney(deposit.remaining));
  const [referenceNo, setReferenceNo] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const banks = (accounts.data ?? []).filter((a) => !a.isUndepositedFunds);
  // Type and balance come from the chart of accounts, to pick the default.
  const chart = useQuery(q.accounts());
  const chosen =
    accountId ||
    (chart.isPending
      ? ''
      : defaultMoneyAccount(
          banks.map((b) => ({ ...chart.data?.find((a) => a.id === b.id), id: b.id })),
          'deposit-refund',
        ));

  const inFlight = useInFlight();
  const submit = inFlight(async () => {
    setServerError(null);
    const amount = cents(amountText);
    const errs = refundProblems({
      remaining: deposit.remaining,
      depositDate: deposit.depositDate,
      date,
      accountId: chosen,
      amount,
    });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      await ds().refundCustomerDeposit(deposit.id, {
        date,
        accountId: chosen,
        amount,
        referenceNo: referenceNo.trim(),
        memo: '',
      });
      rememberAccount('deposit-refund', chosen);
      await invalidate();
      toast(`Refund of ${money(amount)} recorded.`);
      onDone();
    } catch (err) {
      setServerError(errorMessage(err));
    }
  });

  return (
    <DialogContent
      title="Refund unused deposit"
      description={`${deposit.customerName} · unused ${money(deposit.remaining)}`}
    >
      {accounts.isError ? (
        <LoadError error={accounts.error} onRetry={() => void accounts.refetch()} />
      ) : !accounts.data ? (
        <Loading />
      ) : (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label htmlFor="refund-date">Date</Label>
            <Input id="refund-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            {errors.date ? <p className="mt-1 text-xs text-danger">{errors.date}</p> : null}
          </div>
          <div>
            <Label htmlFor="refund-account">Refund from</Label>
            <Select id="refund-account" value={chosen} onChange={(e) => setAccountId(e.target.value)}>
              {banks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
            {errors.accountId ? <p className="mt-1 text-xs text-danger">{errors.accountId}</p> : null}
          </div>
          <div>
            <Label htmlFor="refund-amount">Amount</Label>
            <Input
              id="refund-amount"
              inputMode="decimal"
              className="num text-right"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
            />
            {errors.amount ? <p className="mt-1 text-xs text-danger">{errors.amount}</p> : null}
          </div>
          <div>
            <Label htmlFor="refund-ref">Check no. / reference</Label>
            <Input id="refund-ref" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
          </div>
        </div>
      )}
      <div className="mt-3">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" onClick={() => void submit()}>
          Record refund
        </Button>
      </div>
    </DialogContent>
  );
}

function DepositDetailsDialog({ depositId, fallback }: { depositId: string; fallback: CustomerDeposit }) {
  const locked = useWriteLock();
  const toast = useToast();
  const invalidate = useInvalidate();
  const deposits = useQuery(q.customerDeposits());
  const d = deposits.data?.find((x) => x.id === depositId) ?? fallback;
  const [serverError, setServerError] = useState<string | null>(null);
  const live = d.allocations.filter((a) => !a.voided);

  const inFlight = useInFlight();
  const voidAllocation = inFlight(async (id: string) => {
    setServerError(null);
    try {
      await ds().voidDepositAllocation(id);
      await invalidate();
      toast('Voided. The amount is back on the deposit.');
    } catch (err) {
      setServerError(errorMessage(err));
    }
  });
  const voidDeposit = inFlight(async () => {
    setServerError(null);
    try {
      await ds().voidCustomerDeposit(d.id);
      await invalidate();
      toast('Deposit voided.');
    } catch (err) {
      setServerError(errorMessage(err));
    }
  });

  return (
    <DialogContent
      title={`Deposit ${d.referenceNo || ''}`.trim()}
      description={`${d.customerName} · received ${formatDate(d.depositDate)} · ${depositStatusLabel(d.status)}`}
      className="w-[min(720px,94vw)]"
    >
      <dl className="grid grid-cols-4 gap-3 text-sm">
        {(
          [
            ['Amount', d.amount],
            ['Applied', d.applied],
            ['Refunded', d.refunded],
            ['Unused', d.status === 'voided' ? 0 : d.remaining],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-md border border-border px-3 py-2">
            <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
            <dd className="num font-semibold">{money(value)}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-4 text-sm font-semibold">Applications and refunds</h3>
      {d.allocations.length === 0 ? (
        <p className="mt-1 text-sm text-muted">Nothing applied or refunded yet.</p>
      ) : (
        <table className="mt-1 w-full border-collapse text-sm" aria-label="Applications and refunds">
          <tbody>
            {d.allocations.map((a) => (
              <tr key={a.id} className="border-b border-border last:border-b-0">
                <td className="num py-1.5">{formatDate(a.date)}</td>
                <td className="px-2">
                  {a.type === 'invoice' ? 'Applied to invoice' : 'Refund'}
                  {a.voided ? (
                    <Badge tone="neutral" className="ml-2">
                      Voided
                    </Badge>
                  ) : null}
                </td>
                <td className="num px-2 text-right">{money(a.amount)}</td>
                <td className="w-20 px-2 text-right">
                  {!a.voided ? (
                    <button
                      hidden={locked}
                      type="button"
                      className="text-sm text-primary hover:underline"
                      aria-label={`Void ${a.type === 'invoice' ? 'application' : 'refund'} of ${formatMoney(a.amount)}`}
                      onClick={() => void voidAllocation(a.id)}
                    >
                      Void
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-3">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-4 flex items-center justify-between">
        <p className="text-xs text-muted">
          {live.length ? 'Void the applications and refunds before voiding the deposit.' : ''}
        </p>
        <Button
          variant="danger"
          disabled={d.status === 'voided' || live.length > 0}
          onClick={() => void voidDeposit()}
        >
          Void deposit
        </Button>
      </div>
    </DialogContent>
  );
}
