import { useMemo, useState } from 'react';
import { sq } from '@/data/sales-docs-queries';
import { sfq } from '@/data/sales-forms-queries';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef, RowSelectionState, VisibilityState } from '@tanstack/react-table';
import { ChevronDown, Download, Filter, Printer, Search, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Label, Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { ListLimitNotice } from '@/components/ui/list-limit-notice';
import { useToast } from '@/components/ui/toast';
import { fxQ, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Customer } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { contactAmountText } from '@/features/transactions/txn-fx';
import { todayIso } from '@/lib/dates';
import { ExportMenu } from '@/features/export/ExportMenu';
import { useWriteLock } from '@/lib/write-lock';
import { CustomerFormSheet } from './CustomerFormSheet';
import { MoneyBar, type MoneyBarSegment } from './MoneyBar';
import {
  customerMoneyBar,
  hasForeignCustomer,
  withOverdueFromInvoices,
  isOpenCredit,
  isOpenInvoice,
  isOverdueInvoice,
} from './customer-money-bar';

type Segment = 'estimates' | 'unbilled' | 'overdue' | 'open' | 'paid';

export const SEGMENT_FILTERS: Record<Segment, (c: Customer) => boolean> = {
  estimates: (c) => c.estimates > 0,
  unbilled: (c) => c.unbilled > 0,
  overdue: (c) => c.overdueBalance > 0,
  open: (c) => c.openBalance > 0,
  paid: (c) => c.recentlyPaid > 0,
};

/** Customers list (spec 4.0 + 4.1). */
export function CustomersPage() {
  const customersQuery = useQuery(q.customers());
  const toast = useToast();
  const sample = useIsSampleData();
  // Every invoice (all pages, read once here): overdue balances count invoices past the engine's first page, and
  // foreign customers' figures come from them too.
  const allInvoices = useQuery({ ...q.allInvoices(), enabled: !sample });
  const customers = useMemo(
    () => withOverdueFromInvoices(customersQuery.data ?? [], allInvoices.data, todayIso()),
    [customersQuery.data, allInvoices.data],
  );
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: payments = [] } = useQuery({ ...q.payments(), enabled: !sample });
  const search0 = useSearch({ strict: false }) as { new?: '1' };
  const [formOpen, setFormOpen] = useState(search0.new === '1');
  const setActive = useMutation({
    mutationFn: async ({ ids, active }: { ids: string[]; active: boolean }) => {
      for (const id of ids) await ds().setCustomerActive(id, active);
    },
    onSuccess: (_d, { ids, active }) => {
      toast(
        `${ids.length} ${ids.length === 1 ? 'customer' : 'customers'} made ${active ? 'active' : 'inactive'}.`,
      );
      setSelection({});
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (err) => toast(errorMessage(err), 'info'),
  });
  const [segment, setSegment] = useState<Segment | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [compact, setCompact] = useState(false);
  const [visibility, setVisibility] = useState<VisibilityState>({
    email: false,
    address: false,
    customerType: false,
    currency: false,
  });
  // M8-FX: with multi-currency on, the Currency column starts shown (once; the user can still hide it).
  const fxSettings = useQuery(fxQ.settings()).data;
  const fxOn = Boolean(fxSettings?.enabled);
  const [currencyDefaulted, setCurrencyDefaulted] = useState(false);
  if (fxOn && !currencyDefaulted) {
    setCurrencyDefaulted(true);
    setVisibility((v) => ({ ...v, currency: true }));
  }

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return customers.filter(
      (c) =>
        (status === 'all' || (status === 'active' ? c.active : !c.active)) &&
        (!segment || SEGMENT_FILTERS[segment](c)) &&
        (!s ||
          c.displayName.toLowerCase().includes(s) ||
          c.company?.toLowerCase().includes(s) ||
          c.email?.toLowerCase().includes(s) ||
          c.phone?.includes(s)),
    );
  }, [customers, search, status, segment]);

  // M8-FX slice 4: foreign customers' open and overdue balances come from their invoices at the stored rates.
  const foreignCustomers = hasForeignCustomer(customers, fxSettings);
  // Every invoice and credit memo (all pages), so no older open balance or credit is left out.
  const invoices = useMemo(() => allInvoices.data ?? [], [allInvoices.data]);
  const { data: credits = [] } = useQuery({
    ...sfq.allCreditMemos(),
    enabled: foreignCustomers || !sample,
    retry: false,
  });
  const bar = useMemo(
    () =>
      customerMoneyBar(
        customers,
        foreignCustomers ? invoices : [],
        payments,
        fxSettings,
        todayIso(),
        foreignCustomers ? credits : [],
      ),
    [customers, foreignCustomers, invoices, payments, fxSettings, credits],
  );
  const count = (pred: (c: Customer) => boolean) => customers.filter(pred).length;

  const allSegments: MoneyBarSegment<Segment>[] = [
    {
      id: 'estimates',
      group: 'Unbilled',
      label: 'Estimates',
      amount: 455_000,
      count: count(SEGMENT_FILTERS.estimates),
      tone: 'info',
    },
    {
      id: 'unbilled',
      group: 'Unbilled',
      label: 'Unbilled income',
      amount: 318_200,
      count: count(SEGMENT_FILTERS.unbilled),
      tone: 'primary',
    },
    {
      id: 'overdue',
      group: 'Unpaid',
      label: 'Overdue invoices',
      amount: bar.overdue.amount,
      unconverted: bar.overdue.unconverted,
      // The label says invoices, so count those; sample data has no invoice list here.
      count: allInvoices.data
        ? allInvoices.data.filter((i) => isOverdueInvoice(i, todayIso())).length
        : count(SEGMENT_FILTERS.overdue),
      tone: 'danger',
    },
    {
      id: 'open',
      group: 'Unpaid',
      label: 'Open invoices and credits',
      amount: bar.open.amount,
      unconverted: bar.open.unconverted,
      count: allInvoices.data
        ? allInvoices.data.filter(isOpenInvoice).length + credits.filter(isOpenCredit).length
        : count(SEGMENT_FILTERS.open),
      tone: 'warning',
    },
    {
      id: 'paid',
      group: 'Paid',
      label: 'Recently paid',
      amount: 2_744_910,
      count: count(SEGMENT_FILTERS.paid),
      tone: 'positive',
    },
  ];
  // Estimates, unbilled income and the paid amount are sample-only until the engine reports them (later M3/M4).
  const segments = sample
    ? allSegments
    : allSegments
        .filter((sg) => sg.id !== 'estimates' && sg.id !== 'unbilled')
        .map((sg) =>
          sg.id === 'paid' ? { ...sg, amount: bar.paid.amount, unconverted: bar.paid.unconverted } : sg,
        );

  const selectedCount = Object.values(selection).filter(Boolean).length;

  const columns = useMemo<ColumnDef<Customer, unknown>[]>(
    () => [
      {
        id: 'name',
        header: 'Customer/Company',
        accessorFn: (c) => c.displayName,
        cell: ({ row: { original: c } }) => (
          <div>
            <span className="font-medium text-primary">{c.displayName}</span>
            {c.company && c.company !== c.displayName ? (
              <div className="text-xs text-muted">{c.company}</div>
            ) : null}
            {!c.active ? <div className="text-xs text-subtle">(deleted)</div> : null}
          </div>
        ),
      },
      {
        id: 'phone',
        header: 'Phone',
        accessorFn: (c) => c.phone ?? '',
        cell: (i) => <span className="num">{String(i.getValue())}</span>,
      },
      { id: 'email', header: 'Email', accessorFn: (c) => c.email ?? '' },
      { id: 'address', header: 'Billing address', accessorFn: (c) => c.billingAddress.replace('\n', ', ') },
      { id: 'customerType', header: 'Customer type', accessorFn: (c) => c.customerType ?? '' },
      { id: 'currency', header: 'Currency', accessorFn: (c) => c.currency },
      {
        id: 'openBalance',
        header: 'Open balance',
        accessorFn: (c) => c.openBalance,
        meta: { align: 'right', width: '150px' },
        cell: ({ row: { original: c } }) => (
          <Money className={cn(c.overdueBalance > 0 && 'text-danger')}>
            {contactAmountText(c.openBalance, c.currency, fxSettings)}
          </Money>
        ),
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '190px' },
        cell: ({ row: { original: c } }) => (
          <RowAction customer={c} onActive={(active) => setActive.mutate({ ids: [c.id], active })} />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fxSettings],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Customers {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <div className="ml-auto mr-2">
          <ExportMenu resource="customers" />
        </div>
        <div className="flex">
          <Button variant="primary" className="rounded-r-none" onClick={() => setFormOpen(true)}>
            New customer
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="primary"
                className="rounded-l-none border-l border-white/25 px-2"
                aria-label="More new customer options"
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem>Import customers</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <CustomerFormSheet
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          if (!o && search0.new) void navigate({ to: '/customers', search: {}, replace: true });
        }}
        onSaved={(id) => void navigate({ to: '/customers/$id', params: { id } })}
      />

      {customersQuery.isError ? (
        <LoadError
          className="mt-6"
          error={customersQuery.error}
          onRetry={() => void customersQuery.refetch()}
        />
      ) : null}
      {customersQuery.isPending ? <Loading label="Loading customers…" /> : null}

      <ListLimitNotice lists={['invoices', 'payments']} />
      <MoneyBar className="mt-4" segments={segments} active={segment} onSelect={setSegment} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button disabled={selectedCount === 0}>
              Batch actions <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={() => toast(`Email queued for ${selectedCount} customers (sample).`)}>
              Email
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => toast(`Statements prepared for ${selectedCount} customers (sample).`)}
            >
              Send statements
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                setActive.mutate({
                  ids: Object.keys(selection).filter((id) => selection[id]),
                  active: false,
                })
              }
            >
              Make inactive
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <label className="relative">
          <span className="sr-only">Search customers</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search"
            className="h-8 w-64 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
          />
        </label>
        <Popover>
          <PopoverTrigger asChild>
            <Button>
              <Filter /> Filter
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-60">
            <Label htmlFor="cust-status">Status</Label>
            <Select
              id="cust-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </Select>
          </PopoverContent>
        </Popover>
        {segment ? (
          <button
            type="button"
            className="text-sm text-primary hover:underline"
            onClick={() => setSegment(null)}
          >
            Clear filter
          </button>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Print list">
            <Printer />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Export to spreadsheet">
            <Download />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Table settings">
                <Settings2 />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel>Columns</DropdownMenuLabel>
              {(
                [
                  ['email', 'Email'],
                  ['address', 'Address'],
                  ['customerType', 'Customer type'],
                  ['currency', 'Currency'],
                ] as const
              ).map(([id, label]) => (
                <DropdownMenuCheckboxItem
                  key={id}
                  checked={visibility[id] !== false}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(v) => setVisibility({ ...visibility, [id]: v })}
                >
                  {label}
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={status === 'all'}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={(v) => setStatus(v ? 'all' : 'active')}
              >
                Include inactive
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={compact}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={setCompact}
              >
                Compact
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="mt-3">
        <DataTable
          ariaLabel="Customers"
          data={rows}
          columns={columns}
          getRowId={(c) => c.id}
          selectable
          rowSelection={selection}
          onRowSelectionChange={setSelection}
          columnVisibility={visibility}
          compact={compact}
          onRowClick={(c) => void navigate({ to: '/customers/$id', params: { id: c.id } })}
          emptyMessage={
            customers.length === 0 && !customersQuery.isPending
              ? 'No customers yet. Choose New customer to add one.'
              : 'No customers match this view.'
          }
        />
      </div>
    </div>
  );
}

function RowAction({ customer, onActive }: { customer: Customer; onActive: (active: boolean) => void }) {
  const locked = useWriteLock();
  const navigate = useNavigate();
  const modules = useQuery(sq.modules()).data;
  return (
    <div className="inline-flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
      {customer.openBalance > 0 ? (
        <Link
          hidden={locked}
          to="/receive-payment"
          search={{ customerId: customer.id }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Receive payment
        </Link>
      ) : (
        <Link
          hidden={locked}
          to="/invoices/new"
          search={{ customerId: customer.id }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Create invoice
        </Link>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
          aria-label={`More actions for ${customer.displayName}`}
        >
          <ChevronDown className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {customer.openBalance > 0 ? (
            <DropdownMenuItem
              onSelect={() => void navigate({ to: '/invoices/new', search: { customerId: customer.id } })}
            >
              Create invoice
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onSelect={() => void navigate({ to: '/sales-receipts/new', search: { customerId: customer.id } })}
          >
            Create sales receipt
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!modules?.estimates}
            onSelect={() => void navigate({ to: '/estimates/new', search: { customerId: customer.id } })}
          >
            Create estimate
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!modules?.delayed}
            onSelect={() =>
              void navigate({ to: '/delayed-charges/new', search: { customerId: customer.id } })
            }
          >
            Create charge
          </DropdownMenuItem>
          <DropdownMenuItem disabled>Create time activity</DropdownMenuItem>
          <DropdownMenuItem
            disabled={!modules?.statements}
            onSelect={() => void navigate({ to: '/statements/new', search: { customerId: customer.id } })}
          >
            Create statement
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onActive(!customer.active)}>
            {customer.active ? 'Make inactive' : 'Make active'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
