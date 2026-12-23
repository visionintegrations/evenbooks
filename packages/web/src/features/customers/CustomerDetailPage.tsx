import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { withOverdueFromInvoices } from './customer-money-bar';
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
import { ListLimitNotice } from '@/components/ui/list-limit-notice';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { q } from '@/data/queries';
import { TAX_EXEMPT_REASONS, type CustomerDetail } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatAddress } from '@/data/engine/customers';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { invoiceStatus, type StatusTone } from '@/features/invoices/invoice-schema';
import { CustomerFormSheet } from './CustomerFormSheet';
import { onlineByPayment } from '@/features/payments/online-refund';
import { OnlineRefundAction } from '@/features/payments/RefundOnlinePaymentDialog';
import { PaymentFeeAction } from '@/features/payments/PaymentFeeDialog';
import { sq } from '@/data/sales-docs-queries';
import { sfq } from '@/data/sales-forms-queries';
import {
  creditMemoRow,
  paymentBalance,
  refundReceiptRow,
  salesReceiptRow,
  type TxnRow as SalesTxnRow,
} from '@/features/transactions/transaction-filters';
import { CustomerDelayedTab, CustomerStatementsTab } from './CustomerSalesDocs';
import { fxQ } from '@/data/fx-queries';
import { isForeign } from '@/features/currencies/doc-fx';
import { contactAmountText, homeAt } from '@/features/transactions/txn-fx';
import { HomeMoney } from '@/features/transactions/fx-columns';
import { ContactAttachments } from '@/features/attachments/ContactAttachments';
import { ShareLinkDialog } from '@/features/portal/ShareLinkDialog';

interface TxnRow {
  key: string;
  date: string;
  type: string;
  no: string;
  amount: number;
  balance: number;
  status: { label: string; tone: StatusTone };
  to: { kind: 'invoice' | 'payment' | 'sales-receipt' | 'refund-receipt'; id: string } | null;
  /** The received payment's id (payments only), for the M7d Refund action. */
  paymentId: string | null;
  /** M8-FX slice 4: the document's stored rate (foreign customers' pages show the home equivalent). */
  rate?: string;
}

/** A P4c row from the shared Sales list mappers; a credit memo has no form yet (it links to this page). */
function fromTxn(r: SalesTxnRow): TxnRow {
  return {
    key: r.key,
    date: r.date,
    type: r.type,
    no: r.no,
    amount: r.amount,
    balance: r.balance,
    status: { label: r.status.label, tone: r.status.tone },
    to: r.kind === 'sales-receipt' || r.kind === 'refund-receipt' ? { kind: r.kind, id: r.id } : null,
    paymentId: null,
    ...(r.doc?.exchangeRate ? { rate: r.doc.exchangeRate } : {}),
  };
}

/** Customer detail page (spec 4.1): header with balances, Edit, New transaction; Transaction list and details. */
export function CustomerDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const customer = useQuery(q.customer(id));
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const sample = useIsSampleData();
  // The engine's customer has no overdue figure. Every invoice (all pages), as the oldest are the likeliest overdue.
  const invoices = useQuery({ ...q.allInvoices(), enabled: !sample }).data;
  const queryClient = useQueryClient();
  const modules = useQuery(sq.modules()).data;
  const fx = useQuery(fxQ.settings()).data;

  if (customer.isError)
    return <LoadError className="mt-10" error={customer.error} onRetry={() => void customer.refetch()} />;
  if (!customer.data) return <Loading label="Loading customer…" />;
  const c = customer.data;
  // Null until the invoices are read (or when they cannot be), so a missing figure never shows as $0.00.
  const overdue = sample
    ? c.overdueBalance
    : invoices
      ? withOverdueFromInvoices([c], invoices, todayIso())[0]!.overdueBalance
      : null;

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <Link to="/customers" className="text-sm text-primary hover:underline">
        ‹ Customers
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {c.displayName} {!c.active ? <Badge>Inactive</Badge> : null}
          </h1>
          {c.company && c.company !== c.displayName ? <p className="text-muted">{c.company}</p> : null}
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
            {c.email ? (
              <span className="inline-flex items-center gap-1.5">
                <Mail className="size-4" aria-hidden /> {c.email}
              </span>
            ) : null}
            {c.phone ? (
              <span className="inline-flex items-center gap-1.5">
                <Phone className="size-4" aria-hidden /> {c.phone}
              </span>
            ) : null}
            {c.billingAddress ? (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-4" aria-hidden /> {c.billingAddress.replace(/\n/g, ', ')}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex items-start gap-6">
          <dl className="text-right">
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Open balance</dt>
            <dd className="num text-2xl font-semibold">{contactAmountText(c.openBalance, c.currency, fx)}</dd>
            <dt className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">Overdue</dt>
            <dd className="num text-lg text-danger">
              {overdue === null ? '–' : contactAmountText(overdue, c.currency, fx)}
            </dd>
          </dl>
          <div className="flex gap-2">
            <Button onClick={() => setEditing(true)}>Edit</Button>
            {sample ? null : <Button onClick={() => setSharing(true)}>Share portal link</Button>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="primary">
                  New transaction <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => void navigate({ to: '/invoices/new', search: { customerId: c.id } })}
                >
                  Invoice
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => void navigate({ to: '/receive-payment', search: { customerId: c.id } })}
                >
                  Payment
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => void navigate({ to: '/sales-receipts/new', search: { customerId: c.id } })}
                >
                  Sales receipt
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => void navigate({ to: '/refund-receipts/new', search: { customerId: c.id } })}
                >
                  Refund receipt
                </DropdownMenuItem>
                {modules?.estimates ? (
                  <DropdownMenuItem
                    onSelect={() => void navigate({ to: '/estimates/new', search: { customerId: c.id } })}
                  >
                    Estimate
                  </DropdownMenuItem>
                ) : null}
                {modules?.delayed ? (
                  <>
                    <DropdownMenuItem
                      onSelect={() =>
                        void navigate({ to: '/delayed-charges/new', search: { customerId: c.id } })
                      }
                    >
                      Delayed charge
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() =>
                        void navigate({ to: '/delayed-credits/new', search: { customerId: c.id } })
                      }
                    >
                      Delayed credit
                    </DropdownMenuItem>
                  </>
                ) : null}
                {modules?.statements ? (
                  <DropdownMenuItem
                    onSelect={() => void navigate({ to: '/statements/new', search: { customerId: c.id } })}
                  >
                    Statement
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <CustomerFormSheet open={editing} onOpenChange={setEditing} customer={c} />
      {sharing ? (
        <ShareLinkDialog
          target={{ kind: 'portal', id: c.id, label: c.displayName }}
          onClose={() => setSharing(false)}
        />
      ) : null}

      <Tabs defaultValue="transactions" className="mt-6">
        <TabsList>
          <TabsTrigger value="transactions">Transaction list</TabsTrigger>
          {modules?.statements ? <TabsTrigger value="statements">Statements</TabsTrigger> : null}
          {modules?.delayed ? <TabsTrigger value="delayed">Delayed charges and credits</TabsTrigger> : null}
          <TabsTrigger value="details">Customer details</TabsTrigger>
          <TabsTrigger value="attachments">Attachments</TabsTrigger>
        </TabsList>
        {modules?.statements ? (
          <TabsContent value="statements" className="mt-3">
            <CustomerStatementsTab customerId={c.id} />
          </TabsContent>
        ) : null}
        {modules?.delayed ? (
          <TabsContent value="delayed" className="mt-3">
            <CustomerDelayedTab customerId={c.id} />
          </TabsContent>
        ) : null}
        <TabsContent value="transactions" className="mt-3">
          <TransactionList
            customerId={c.id}
            foreignCurrency={isForeign(fx, c.currency) ? c.currency.toUpperCase() : null}
            home={fx?.baseCurrency ?? ''}
          />
        </TabsContent>
        <TabsContent value="details" className="mt-3">
          <Details
            c={c}
            onRetry={() => {
              void queryClient.invalidateQueries({ queryKey: ['capabilities'] });
              void customer.refetch();
            }}
          />
        </TabsContent>
        <TabsContent value="attachments" className="mt-3">
          <ContactAttachments kind="Customer" contactId={c.id} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function TransactionList({
  customerId,
  foreignCurrency,
  home,
}: {
  customerId: string;
  /** M8-FX slice 4: the customer's currency when it is not home (amounts are then in it); null at home. */
  foreignCurrency: string | null;
  home: string;
}) {
  const invoices = useQuery(q.invoices(customerId));
  const payments = useQuery(q.payments(customerId));
  // P4c: receipts, refund receipts (one row each, D2) and credit memos; a failure shows a notice above the list.
  const receipts = useQuery({ ...sfq.salesReceipts(customerId), retry: false });
  const refunds = useQuery({ ...sfq.refundReceipts(customerId), retry: false });
  const memos = useQuery({ ...sfq.creditMemos(customerId), retry: false });
  const online = useQuery(q.onlinePayments());
  const onlineMap = useMemo(() => onlineByPayment(online.data), [online.data]);
  // M7e: payments with a processing fee document, refunded or not (the fee stays reachable after a full refund).
  const withFee = useQuery(q.onlineFeePayments());
  const feeMap = useMemo(() => onlineByPayment(withFee.data), [withFee.data]);
  const navigate = useNavigate();
  const today = todayIso();
  const rows = useMemo<TxnRow[]>(
    () =>
      [
        ...(invoices.data ?? []).map((i) => ({
          key: `inv-${i.id}`,
          date: i.invoiceDate,
          type: 'Invoice' as const,
          no: i.invoiceNo,
          amount: i.total,
          balance: i.balance,
          status: invoiceStatus(i, today),
          to: { kind: 'invoice' as const, id: i.id },
          paymentId: null,
          ...(i.exchangeRate ? { rate: i.exchangeRate } : {}),
        })),
        ...(payments.data ?? []).map((p) => ({
          key: `pay-${p.id}`,
          date: p.paymentDate,
          type: 'Payment' as const,
          no: p.paymentNo,
          amount: -p.amount,
          ...paymentBalance(p),
          to: { kind: 'payment' as const, id: p.id },
          paymentId: p.id,
          ...(p.exchangeRate ? { rate: p.exchangeRate } : {}),
        })),
        ...(receipts.data ?? []).map((r) => fromTxn(salesReceiptRow(r))),
        ...(refunds.data ?? []).map((r) => fromTxn(refundReceiptRow(r))),
        ...(memos.data ?? []).map((m) => fromTxn(creditMemoRow(m))),
      ].sort((a, b) => b.date.localeCompare(a.date)),
    [invoices.data, payments.data, receipts.data, refunds.data, memos.data, today],
  );
  // M8-FX slice 4: a foreign customer's documents are in its currency ("1,000.00 EUR"); home: as before.
  const money = useCallback(
    (cents: number) =>
      foreignCurrency ? `${formatMoney(cents)} ${foreignCurrency}` : formatMoney(cents, { symbol: true }),
    [foreignCurrency],
  );
  const columns = useMemo<ColumnDef<TxnRow, unknown>[]>(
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
        header: 'Balance',
        accessorFn: (r) => r.balance,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: r } }) => <Money>{money(r.balance)}</Money>,
      },
      {
        id: 'amount',
        header: 'Total',
        accessorFn: (r) => r.amount,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: r } }) => <Money>{money(r.amount)}</Money>,
      },
      ...(foreignCurrency
        ? [
            {
              id: 'homeAmount',
              header: `Total (${home})`,
              accessorFn: (r: TxnRow) => homeAt(r.amount, r.rate),
              meta: { align: 'right' as const, width: '130px' },
              cell: ({ row: { original: r } }: { row: { original: TxnRow } }) => (
                <HomeMoney cents={homeAt(r.amount, r.rate)} />
              ),
            } satisfies ColumnDef<TxnRow, unknown>,
          ]
        : []),
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (r) => r.status.label,
        cell: ({ row: { original: r } }) => <Badge tone={r.status.tone}>{r.status.label}</Badge>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '230px' },
        cell: ({ row: { original: r } }) =>
          r.paymentId ? (
            <span className="inline-flex items-center gap-3">
              <OnlineRefundAction payment={onlineMap.get(r.paymentId)} />
              <PaymentFeeAction payment={feeMap.get(r.paymentId)} />
            </span>
          ) : null,
      },
    ],
    [onlineMap, feeMap, foreignCurrency, home, money],
  );
  if (invoices.isError || payments.isError)
    return (
      <LoadError
        error={invoices.error ?? payments.error}
        onRetry={() => {
          void invoices.refetch();
          void payments.refetch();
        }}
      />
    );
  if (invoices.isPending || payments.isPending) return <Loading label="Loading transactions…" />;
  const p4cError = receipts.error ?? refunds.error ?? memos.error;
  return (
    <>
      <ListLimitNotice lists={['invoices', 'payments', 'salesReceipts', 'creditMemos']} />
      {p4cError ? (
        <LoadError
          className="mb-3 max-w-none"
          title="Sales receipts, refund receipts or credit memos couldn’t load, so they’re missing below."
          error={p4cError}
          onRetry={() => {
            void receipts.refetch();
            void refunds.refetch();
            void memos.refetch();
          }}
        />
      ) : null}
      <DataTable
        ariaLabel="Transactions"
        data={rows}
        columns={columns}
        getRowId={(r) => r.key}
        onRowClick={(r) => {
          if (r.to?.kind === 'payment') void navigate({ to: '/payments/$id', params: { id: r.to.id } });
          else if (r.to?.kind === 'sales-receipt')
            void navigate({ to: '/sales-receipts/$id', params: { id: r.to.id } });
          else if (r.to?.kind === 'refund-receipt')
            void navigate({ to: '/refund-receipts/$id', params: { id: r.to.id } });
          else if (r.to) void navigate({ to: '/invoices/$id', params: { id: r.to.id } });
        }}
        emptyMessage="No transactions yet."
      />
    </>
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

function Details({ c, onRetry }: { c: CustomerDetail; onRetry: () => void }) {
  const sample = useIsSampleData();
  const { data: terms = [] } = useQuery(q.paymentTerms());
  const { data: customers = [] } = useQuery(q.customers());
  const p = c.profile;
  const name = (id: string) => customers.find((x) => x.id === id)?.displayName ?? `#${id}`;
  const reason = TAX_EXEMPT_REASONS.find(([v]) => v === p?.taxExemptReason)?.[1] ?? p?.taxExemptReason;
  return (
    <div className="grid grid-cols-1 gap-8 rounded-md border border-border bg-surface p-5 md:grid-cols-2">
      <dl>
        <Row label="Customer">{c.displayName}</Row>
        <Row label="Name">{[c.salutation, c.firstName, c.lastName].filter(Boolean).join(' ')}</Row>
        <Row label="Company">{c.company}</Row>
        <Row label="Email">{c.email}</Row>
        <Row label="Phone">{c.phone}</Row>
        <Row label="Mobile">{c.mobile}</Row>
        <Row label="Website">{c.website}</Row>
        <Row label="Billing address">
          <span className="whitespace-pre-line">{formatAddress(c.billing)}</span>
        </Row>
        <Row label="Shipping address">
          <span className="whitespace-pre-line">{formatAddress(c.shipping)}</span>
        </Row>
        <Row label="Notes">
          <span className="whitespace-pre-line">{c.note}</span>
        </Row>
      </dl>
      <dl>
        <Row label="Customer type">{c.contactType === 'business' ? 'Business' : 'Individual'}</Row>
        <Row label="Currency">{c.currency}</Row>
        {p ? (
          <>
            <Row label="Terms">
              {p.termId ? (terms.find((t) => t.id === p.termId)?.name ?? '') : 'Company default'}
            </Row>
            <Row label="Parent customer">
              {p.parentId ? (
                <Link
                  to="/customers/$id"
                  params={{ id: p.parentId }}
                  className="text-primary hover:underline"
                >
                  {name(p.parentId)}
                </Link>
              ) : null}
            </Row>
            {p.parentId ? (
              <Row label="Bill">{p.billWithParent ? 'Bill parent customer' : 'Bill this customer'}</Row>
            ) : null}
            <Row label="Sub-customers">
              {p.subCustomerIds.length
                ? p.subCustomerIds.map((sid, i) => (
                    <span key={sid}>
                      {i ? ', ' : ''}
                      <Link to="/customers/$id" params={{ id: sid }} className="text-primary hover:underline">
                        {name(sid)}
                      </Link>
                    </span>
                  ))
                : null}
            </Row>
            {p.subCustomerIds.length ? (
              <Row label="Balance with sub-customers">
                <span className="num">{formatMoney(p.openBalanceWithSubCustomers, { symbol: true })}</span>
              </Row>
            ) : null}
            <Row label="Tax exempt">
              {p.taxExempt
                ? `Yes: ${reason ?? ''}${p.taxExemptionDetails ? ` (${p.taxExemptionDetails})` : ''}`
                : 'No'}
            </Row>
            <Row label="Credit limit">
              {p.creditLimit !== null ? (
                <span className="num">{formatMoney(p.creditLimit, { symbol: true })}</span>
              ) : null}
            </Row>
            {p.availableCredit !== null ? (
              <Row label="Available credit">
                <span className={p.availableCredit < 0 ? 'num text-danger' : 'num'}>
                  {formatMoney(p.availableCredit, { symbol: true })}
                </span>
              </Row>
            ) : null}
          </>
        ) : c.profileStatus === 'unavailable' ? (
          <div role="alert" className="rounded-md border border-warning/40 bg-warning-soft p-3 text-sm">
            <p className="font-medium">Profile details are unavailable right now.</p>
            <p className="mt-0.5 text-muted">
              Terms, sub-customers, tax exemption and credit limit couldn’t be loaded (server error). They are
              unchanged.
            </p>
            <Button size="sm" className="mt-2" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted">
            {sample ? '' : 'Terms, sub-customers, tax exemption and credit limits need a newer engine.'}
          </p>
        )}
      </dl>
    </div>
  );
}
