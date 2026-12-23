import { useMemo, useState } from 'react';
import { LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ListLimitNotice } from '@/components/ui/list-limit-notice';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import { sfq } from '@/data/sales-forms-queries';
import { opq } from '@/data/online-payments';
import { useIsSampleData } from '@/data/use-sample-data';
import { MoneyBar, type MoneyBarSegment } from '@/features/customers/MoneyBar';
import { onlineByPayment } from '@/features/payments/online-refund';
import { OnlineRefundAction } from '@/features/payments/RefundOnlinePaymentDialog';
import { PaymentFeeAction } from '@/features/payments/PaymentFeeDialog';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import {
  filterTransactions,
  inSalesSegment,
  creditMemoRow,
  invoiceRow,
  NO_FILTER,
  paymentRow,
  refundReceiptRow,
  salesMoneyBar,
  salesReceiptRow,
  type SalesSegment,
  type TxnFilter,
  type TxnKind,
  type TxnRow,
} from './transaction-filters';
import { contactsOf, TxnToolbar } from './TxnToolbar';
import { foreignAmountColumn, HomeMoney, homeHeader, txnForeign, useTxnFx } from './fx-columns';
import { useOpenTxn } from './use-open-txn';

const TYPES: { value: string; label: string; kinds: TxnKind[] }[] = [
  { value: 'all', label: 'All transactions', kinds: [] },
  { value: 'invoice', label: 'Invoices', kinds: ['invoice'] },
  { value: 'payment', label: 'Money received', kinds: ['payment'] },
  { value: 'sales-receipt', label: 'Sales receipts', kinds: ['sales-receipt'] },
  { value: 'credit-memo', label: 'Credit memos', kinds: ['credit-memo'] },
  { value: 'refund-receipt', label: 'Refund receipts', kinds: ['refund-receipt'] },
];

/** Sales transactions (spec 4.5 "All sales"): money bar, filters, Date · Type · No. · Customer · Amount · Status. */
export function AllSalesPage() {
  const invoices = useQuery(q.invoices());
  const payments = useQuery(q.payments());
  const customers = useQuery(q.customers());
  // P4c: sales receipts, refund receipts (one row each, D2) and credit memos. A failure shows a notice above the
  // list (the other rows still show).
  const receipts = useQuery({ ...sfq.salesReceipts(), retry: false });
  const refunds = useQuery({ ...sfq.refundReceipts(), retry: false });
  const memos = useQuery({ ...sfq.creditMemos(), retry: false });
  // M7d: online payments that can still be refunded (none in sample data); a failure only hides the action.
  const online = useQuery(q.onlinePayments());
  const onlineMap = useMemo(() => onlineByPayment(online.data), [online.data]);
  // M7e: payments with a processing fee document, refunded or not (the fee stays reachable after a full refund).
  const withFee = useQuery(q.onlineFeePayments());
  const feeMap = useMemo(() => onlineByPayment(withFee.data), [withFee.data]);
  const navigate = useNavigate();
  const open = useOpenTxn();
  const sample = useIsSampleData();
  // M7: payments recorded from an online payment get an "Online payment" tag.
  const intents = useQuery({ ...opq.intents(), enabled: !sample, retry: false });
  const onlineRefs = useMemo(
    () =>
      new Map(
        (intents.data ?? [])
          .filter((i) => i.paymentReceivedId)
          .map((i) => [i.paymentReceivedId!, i.providerRef ?? i.publicRef]),
      ),
    [intents.data],
  );
  const [type, setType] = useState('all');
  const [filter, setFilter] = useState<TxnFilter>(NO_FILTER);
  const [segment, setSegment] = useState<SalesSegment | null>(null);
  const today = todayIso();

  const base = useMemo<TxnRow[]>(() => {
    const names = new Map((customers.data ?? []).map((c) => [c.id, c.displayName]));
    return [
      ...(invoices.data ?? []).map((i) => invoiceRow(i, today)),
      ...(payments.data ?? []).map((p) => paymentRow(p, names)),
      ...(receipts.data ?? []).map(salesReceiptRow),
      ...(refunds.data ?? []).map((r) =>
        refundReceiptRow({ ...r, customerName: r.customerName || (names.get(r.customerId) ?? '') }),
      ),
      ...(memos.data ?? []).map(creditMemoRow),
    ];
  }, [invoices.data, payments.data, customers.data, receipts.data, refunds.data, memos.data, today]);
  // M8-FX slice 4: foreign rows carry their home equivalent; with multi-currency off `all` is `base` itself.
  const { rows: all, fx, show: showForeign } = useTxnFx(base, customers.data);
  const rows = useMemo(() => {
    const filtered = filterTransactions(all, filter, today);
    return segment ? filtered.filter((r) => inSalesSegment(r, segment, today)) : filtered;
  }, [all, filter, segment, today]);

  const bar = salesMoneyBar(all, today);
  const segments: MoneyBarSegment<SalesSegment>[] = [
    { id: 'overdue', group: 'Unpaid', label: 'Overdue', tone: 'danger', ...bar.overdue },
    { id: 'open', group: 'Unpaid', label: 'Open invoices', tone: 'warning', ...bar.open },
    { id: 'paid', group: 'Paid (last 30 days)', label: 'Paid', tone: 'positive', ...bar.paid },
  ];

  const columns = useMemo<ColumnDef<TxnRow, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (r) => r.date,
        cell: ({ row: { original: r } }) => <span className="num">{formatDate(r.date)}</span>,
      },
      {
        id: 'type',
        meta: { filter: 'choice' },
        header: 'Type',
        accessorFn: (r) => r.type,
        cell: ({ row: { original: r } }) =>
          r.kind === 'payment' && onlineRefs.has(r.id) ? (
            <span>
              {r.type}{' '}
              <Badge tone="info" title={`Provider reference ${onlineRefs.get(r.id)}`}>
                Online payment
              </Badge>
            </span>
          ) : (
            r.type
          ),
      },
      { id: 'no', header: 'No.', accessorFn: (r) => r.no },
      { id: 'customer', header: 'Customer', accessorFn: (r) => r.contactName },
      ...(showForeign ? [foreignAmountColumn(txnForeign)] : []),
      {
        id: 'amount',
        header: homeHeader('Amount', fx, showForeign),
        accessorFn: (r) => (r.fx ? r.fx.home : r.amount),
        meta: { align: 'right', width: '140px' },
        cell: ({ row: { original: r } }) =>
          r.fx ? <HomeMoney cents={r.fx.home} /> : <Money>{formatMoney(r.amount, { symbol: true })}</Money>,
      },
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
        meta: { align: 'right', width: '240px' },
        cell: ({ row: { original: r } }) =>
          r.kind === 'invoice' && r.balance > 0 ? (
            <Link
              to="/receive-payment"
              search={{ customerId: r.contactId, invoiceId: r.id }}
              className="text-sm font-medium text-primary hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              Receive payment
            </Link>
          ) : (
            <span className="inline-flex items-center gap-3">
              {r.kind === 'payment' ? <OnlineRefundAction payment={onlineMap.get(r.id)} /> : null}
              {r.kind === 'payment' ? <PaymentFeeAction payment={feeMap.get(r.id)} /> : null}
              <button
                type="button"
                className="text-sm font-medium text-primary hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  open(r);
                }}
              >
                {r.kind === 'invoice' ? 'View/Edit' : 'View'}
              </button>
            </span>
          ),
      },
    ],
    [open, onlineRefs, onlineMap, feeMap, showForeign, fx],
  );

  const error = invoices.error ?? payments.error ?? customers.error;
  const p4cError = receipts.error ?? refunds.error ?? memos.error;
  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Sales transactions {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="primary">
              New transaction <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void navigate({ to: '/invoices/new' })}>
              Invoice
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void navigate({ to: '/receive-payment' })}>
              Receive payment
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error ? (
        <LoadError
          className="mt-6"
          error={error}
          onRetry={() => {
            void invoices.refetch();
            void payments.refetch();
            void customers.refetch();
          }}
        />
      ) : invoices.isPending || payments.isPending || customers.isPending ? (
        <Loading label="Loading sales transactions…" />
      ) : (
        <>
          <ListLimitNotice lists={['invoices', 'payments', 'salesReceipts', 'creditMemos']} />
          {p4cError ? (
            <LoadError
              className="mt-3 max-w-none"
              title="Sales receipts, refund receipts or credit memos couldn’t load, so they’re missing below."
              error={p4cError}
              onRetry={() => {
                void receipts.refetch();
                void refunds.refetch();
                void memos.refetch();
              }}
            />
          ) : null}
          <MoneyBar className="mt-4" segments={segments} active={segment} onSelect={setSegment} />
          <TxnToolbar
            filter={filter}
            onChange={(patch) => setFilter((f) => ({ ...f, ...patch }))}
            typeOptions={TYPES}
            typeValue={type}
            onType={(value) => {
              setType(value);
              setFilter((f) => ({ ...f, kinds: TYPES.find((t) => t.value === value)?.kinds ?? [] }));
            }}
            contactLabel="Customer"
            contacts={contactsOf(all)}
            searchPlaceholder="Search by no. or customer"
          />
          <div className="mt-3">
            {all.length === 0 ? (
              <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
                <p className="font-medium">No sales yet</p>
                <p className="mt-1 text-sm text-muted">Invoices and payments you receive show up here.</p>
                <Button
                  variant="primary"
                  className="mt-4"
                  onClick={() => void navigate({ to: '/invoices/new' })}
                >
                  Create invoice
                </Button>
              </div>
            ) : (
              <DataTable
                ariaLabel="Sales transactions"
                caps={[
                  { loaded: invoices.data?.length ?? 0, cap: LIST_LIMIT, noun: 'invoices' },
                  { loaded: payments.data?.length ?? 0, cap: LIST_LIMIT, noun: 'payments' },
                  { loaded: receipts.data?.length ?? 0, cap: LIST_LIMIT, noun: 'sales receipts' },
                  { loaded: refunds.data?.length ?? 0, cap: LIST_LIMIT, noun: 'refund receipts' },
                  { loaded: memos.data?.length ?? 0, cap: LIST_LIMIT, noun: 'credit memos' },
                ]}
                data={rows}
                columns={columns}
                getRowId={(r) => r.key}
                onRowClick={open}
                emptyMessage="No transactions match these filters."
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
