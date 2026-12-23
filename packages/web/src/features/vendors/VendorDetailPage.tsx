import { useCallback, useMemo, useState } from 'react';
import { LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown, Mail, MapPin, Phone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ContactAttachments } from '@/features/attachments/ContactAttachments';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { BillPaymentSummary, BillSummary, ExpenseSummary, VendorDetail } from '@/data/types';
import { formatAddress } from '@/data/engine/customers';
import { vcq, type VendorCreditSummary } from '@/data/vendor-credits';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { VendorFormSheet } from './VendorFormSheet';
import { fxQ } from '@/data/fx-queries';
import { isForeign } from '@/features/currencies/doc-fx';
import { contactAmountText, homeAt } from '@/features/transactions/txn-fx';
import { HomeMoney } from '@/features/transactions/fx-columns';
import { billOverdue, vendorActivity } from './vendor-schema';

type Tone = 'neutral' | 'danger' | 'warning' | 'positive';

export interface VendorTxnRow {
  key: string;
  date: string;
  type: 'Bill' | 'Expense' | 'Bill Payment' | 'Vendor Credit';
  no: string;
  amount: number;
  balance: number;
  status: { label: string; tone: Tone };
  to: { kind: 'bill' | 'expense' | 'vendor-credit'; id: string } | null;
  /** M8-FX slice 4: the document's stored rate (a foreign vendor's page shows the home equivalent). */
  rate?: string;
  /** M8-FX slice 4: always in home currency (expenses are home-only), even for a foreign vendor. */
  home?: true;
}

/**
 * The vendor's bills, expenses, bill payments and vendor credits, newest first (Transaction list tab). A vendor
 * credit lowers what is owed: negative total, its unused credit as a negative open balance.
 */
export function vendorTransactions(
  vendorId: string,
  bills: BillSummary[],
  expenses: ExpenseSummary[],
  payments: BillPaymentSummary[],
  today: string,
  credits: VendorCreditSummary[] = [],
  /** M8-FX slice 4: the vendor's currency is not home (its expenses are still in home currency). */
  foreignVendor = false,
): VendorTxnRow[] {
  const billStatus = (b: BillSummary): VendorTxnRow['status'] =>
    b.balance <= 0
      ? { label: 'Paid', tone: 'positive' }
      : billOverdue(b, today)
        ? { label: 'Overdue', tone: 'danger' }
        : b.paid > 0
          ? { label: 'Partially paid', tone: 'warning' }
          : { label: 'Open', tone: 'neutral' };
  return [
    ...bills
      .filter((b) => b.vendorId === vendorId)
      .map((b) => ({
        key: `bill-${b.id}`,
        date: b.billDate,
        type: 'Bill' as const,
        no: b.billNo,
        amount: b.total,
        balance: b.balance,
        status: billStatus(b),
        to: { kind: 'bill' as const, id: b.id },
        ...(b.exchangeRate ? { rate: b.exchangeRate } : {}),
      })),
    ...expenses
      .filter((e) => e.payeeId === vendorId)
      .map((e) => ({
        key: `exp-${e.id}`,
        date: e.paymentDate,
        type: 'Expense' as const,
        no: e.refNo,
        amount: e.total,
        balance: 0,
        status: { label: 'Paid', tone: 'positive' as const },
        to: { kind: 'expense' as const, id: e.id },
        ...(foreignVendor ? { home: true as const } : {}),
      })),
    ...payments
      .filter((p) => p.vendorId === vendorId)
      .map((p) => ({
        key: `bp-${p.id}`,
        date: p.paymentDate,
        type: 'Bill Payment' as const,
        no: p.paymentNo,
        amount: -p.amount,
        balance: 0,
        status: { label: 'Closed', tone: 'neutral' as const },
        to: null,
        ...(p.exchangeRate ? { rate: p.exchangeRate } : {}),
      })),
    ...credits
      .filter((c) => c.vendorId === vendorId)
      .map((c) => ({
        key: `vc-${c.id}`,
        date: c.date,
        type: 'Vendor Credit' as const,
        no: c.refNo || c.number,
        amount: c.voided ? 0 : -c.total,
        balance: c.voided ? 0 : -c.remaining,
        status: c.voided
          ? { label: 'Voided', tone: 'neutral' as const }
          : c.remaining > 0
            ? { label: 'Unapplied', tone: 'warning' as const }
            : { label: 'Closed', tone: 'neutral' as const },
        to: { kind: 'vendor-credit' as const, id: c.id },
        ...(c.exchangeRate ? { rate: c.exchangeRate } : {}),
      })),
  ].sort((a, b) => b.date.localeCompare(a.date));
}

/** Vendor detail page (spec 4.2): header with balances, Edit, New transaction; Transaction list and details. */
export function VendorDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const vendor = useQuery(q.vendor(id));
  const bills = useQuery(q.bills());
  const billPayments = useQuery(q.billPayments());
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const fx = useQuery(fxQ.settings()).data;
  const overdue = useMemo(
    () =>
      vendorActivity(bills.data ?? [], billPayments.data ?? [], todayIso()).byVendor.get(id)?.overdue ?? 0,
    [bills.data, billPayments.data, id],
  );

  if (vendor.isError)
    return <LoadError className="mt-10" error={vendor.error} onRetry={() => void vendor.refetch()} />;
  if (!vendor.data) return <Loading label="Loading vendor…" />;
  const v = vendor.data;
  const address = formatAddress(v.billing);
  const go = (to: '/bills/new' | '/expenses/new' | '/checks/new' | '/pay-bills' | '/vendor-credits/new') =>
    void navigate({ to, search: { vendorId: v.id } });

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <Link to="/vendors" className="text-sm text-primary hover:underline">
        ‹ Vendors
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {v.displayName} {!v.active ? <Badge>Inactive</Badge> : null}
          </h1>
          {v.company && v.company !== v.displayName ? <p className="text-muted">{v.company}</p> : null}
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
            {v.email ? (
              <span className="inline-flex items-center gap-1.5">
                <Mail className="size-4" aria-hidden /> {v.email}
              </span>
            ) : null}
            {v.phone ? (
              <span className="inline-flex items-center gap-1.5">
                <Phone className="size-4" aria-hidden /> {v.phone}
              </span>
            ) : null}
            {address ? (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-4" aria-hidden /> {address.replace(/\n/g, ', ')}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex items-start gap-6">
          <dl className="text-right">
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Open balance</dt>
            <dd className="num text-2xl font-semibold">{contactAmountText(v.openBalance, v.currency, fx)}</dd>
            <dt className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">Overdue</dt>
            <dd className="num text-lg text-danger">{contactAmountText(overdue, v.currency, fx)}</dd>
          </dl>
          <div className="flex gap-2">
            <Button onClick={() => setEditing(true)}>Edit</Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="primary">
                  New transaction <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => go('/bills/new')}>Bill</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go('/expenses/new')}>Expense</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go('/checks/new')}>Check</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go('/pay-bills')}>Pay bills</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go('/vendor-credits/new')}>Vendor credit</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <VendorFormSheet open={editing} onOpenChange={setEditing} vendor={v} />

      <Tabs defaultValue="transactions" className="mt-6">
        <TabsList>
          <TabsTrigger value="transactions">Transaction list</TabsTrigger>
          <TabsTrigger value="details">Vendor details</TabsTrigger>
          <TabsTrigger value="attachments">Attachments</TabsTrigger>
        </TabsList>
        <TabsContent value="transactions" className="mt-3">
          <TransactionList
            vendorId={v.id}
            foreignCurrency={isForeign(fx, v.currency) ? v.currency.toUpperCase() : null}
            home={fx?.baseCurrency ?? ''}
          />
        </TabsContent>
        <TabsContent value="details" className="mt-3">
          <Details v={v} />
        </TabsContent>
        <TabsContent value="attachments" className="mt-3">
          <ContactAttachments kind="Vendor" contactId={v.id} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** A row's total in home currency: expenses already are; others at their stored rate (null without one). */
const homeOf = (r: VendorTxnRow) => (r.home ? r.amount : homeAt(r.amount, r.rate));

function TransactionList({
  vendorId,
  foreignCurrency,
  home,
}: {
  vendorId: string;
  /** M8-FX slice 4: the vendor's currency when it is not home; null at home. */
  foreignCurrency: string | null;
  home: string;
}) {
  const bills = useQuery(q.bills());
  const expenses = useQuery(q.expenses());
  const payments = useQuery(q.billPayments());
  const credits = useQuery(vcq.list());
  const navigate = useNavigate();
  const rows = useMemo(
    () =>
      vendorTransactions(
        vendorId,
        bills.data ?? [],
        expenses.data ?? [],
        payments.data ?? [],
        todayIso(),
        credits.data ?? [],
        Boolean(foreignCurrency),
      ),
    [vendorId, bills.data, expenses.data, payments.data, credits.data, foreignCurrency],
  );
  // M8-FX slice 4: a foreign vendor's bills, payments and credits are in its currency; home: as before.
  const money = useCallback(
    (r: VendorTxnRow, cents: number) =>
      foreignCurrency && !r.home
        ? `${formatMoney(cents)} ${foreignCurrency}`
        : formatMoney(cents, { symbol: true }),
    [foreignCurrency],
  );
  const columns = useMemo<ColumnDef<VendorTxnRow, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (r) => r.date,
        cell: ({ row: { original: r } }) => <span className="num">{formatDate(r.date)}</span>,
      },
      { id: 'type', meta: { filter: 'choice' }, header: 'Type', accessorFn: (r) => r.type },
      { id: 'no', header: 'No.', accessorFn: (r) => r.no },
      {
        id: 'balance',
        header: 'Open balance',
        accessorFn: (r) => r.balance,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: r } }) => <Money>{money(r, r.balance)}</Money>,
      },
      {
        id: 'amount',
        header: 'Total',
        accessorFn: (r) => r.amount,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: r } }) => <Money>{money(r, r.amount)}</Money>,
      },
      ...(foreignCurrency
        ? [
            {
              id: 'homeAmount',
              header: `Total (${home})`,
              accessorFn: homeOf,
              meta: { align: 'right' as const, width: '130px' },
              cell: ({ row: { original: r } }: { row: { original: VendorTxnRow } }) => (
                <HomeMoney cents={homeOf(r)} />
              ),
            } satisfies ColumnDef<VendorTxnRow, unknown>,
          ]
        : []),
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (r) => r.status.label,
        cell: ({ row: { original: r } }) => <Badge tone={r.status.tone}>{r.status.label}</Badge>,
      },
    ],
    [money, foreignCurrency, home],
  );
  const error = bills.error ?? expenses.error ?? payments.error ?? credits.error;
  if (error)
    return (
      <LoadError
        error={error}
        onRetry={() => {
          void bills.refetch();
          void expenses.refetch();
          void payments.refetch();
          void credits.refetch();
        }}
      />
    );
  if (bills.isPending || expenses.isPending || payments.isPending || credits.isPending)
    return <Loading label="Loading transactions…" />;
  return (
    <DataTable
      ariaLabel="Transactions"
      // Each list is loaded company-wide, then narrowed to this vendor.
      caps={[
        { loaded: bills.data?.length ?? 0, cap: LIST_LIMIT, noun: 'bills' },
        { loaded: expenses.data?.length ?? 0, cap: LIST_LIMIT, noun: 'expenses' },
        { loaded: payments.data?.length ?? 0, cap: LIST_LIMIT, noun: 'bill payments' },
        { loaded: credits.data?.length ?? 0, cap: LIST_LIMIT, noun: 'vendor credits' },
      ]}
      data={rows}
      columns={columns}
      getRowId={(r) => r.key}
      onRowClick={(r) => {
        if (r.to?.kind === 'bill') void navigate({ to: '/bills/$id', params: { id: r.to.id } });
        else if (r.to?.kind === 'expense') void navigate({ to: '/expenses/$id', params: { id: r.to.id } });
        else if (r.to?.kind === 'vendor-credit')
          void navigate({ to: '/vendor-credits/$id', params: { id: r.to.id } });
      }}
      emptyMessage="No transactions yet."
    />
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd>{children || <span className="text-subtle">—</span>}</dd>
    </div>
  );
}

function Details({ v }: { v: VendorDetail }) {
  return (
    <div className="grid grid-cols-1 gap-8 rounded-md border border-border bg-surface p-5 md:grid-cols-2">
      <dl>
        <Row label="Vendor">{v.displayName}</Row>
        <Row label="Name">{[v.salutation, v.firstName, v.lastName].filter(Boolean).join(' ')}</Row>
        <Row label="Company">{v.company}</Row>
        <Row label="Email">{v.email}</Row>
        <Row label="Phone">{v.phone}</Row>
        <Row label="Mobile">{v.mobile}</Row>
        <Row label="Website">{v.website}</Row>
        <Row label="Address">
          <span className="whitespace-pre-line">{formatAddress(v.billing)}</span>
        </Row>
        <Row label="Notes">
          <span className="whitespace-pre-line">{v.note}</span>
        </Row>
      </dl>
      <dl>
        <Row label="Account no.">{v.accountNo}</Row>
        <Row label="Currency">{v.currency}</Row>
        <Row label="Terms">
          <span className="text-subtle">Not available yet</span>
        </Row>
        <Tax1099Rows vendorId={v.id} />
      </dl>
    </div>
  );
}

/** M7-3a: the 1099 flag and masked business ID, when the engine has the 1099 module. */
function Tax1099Rows({ vendorId }: { vendorId: string }) {
  const profile = useQuery({
    queryKey: ['vendor-tax-profile', vendorId],
    queryFn: () => ds().vendorTaxProfile(vendorId),
  });
  if (!profile.data) {
    return (
      <Row label="Track payments for 1099">
        <span className="text-subtle">{profile.isPending ? '…' : 'Not available yet'}</span>
      </Row>
    );
  }
  return (
    <>
      <Row label="Business ID no.">{profile.data.taxIdMasked}</Row>
      <Row label="Track payments for 1099">{profile.data.track1099 ? 'Yes' : 'No'}</Row>
    </>
  );
}
