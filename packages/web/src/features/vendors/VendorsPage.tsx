import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { fxQ, PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Vendor } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { todayIso } from '@/lib/dates';
import { contactAmountText, currencyByContact } from '@/features/transactions/txn-fx';
import { MoneyBar, type MoneyBarSegment } from '@/features/customers/MoneyBar';
import { ExportMenu } from '@/features/export/ExportMenu';
import { VendorFormSheet } from './VendorFormSheet';
import { showCurrencyPicker } from '@/features/currencies/fx-model';
import { useWriteLock } from '@/lib/write-lock';
import { inSegment, vendorActivity, type VendorSegment } from './vendor-schema';

/** Vendors list (spec 4.0 + 4.2). */
export function VendorsPage() {
  const vendorsQuery = useQuery(q.allVendors());
  const bills = useQuery(q.bills());
  const billPayments = useQuery(q.billPayments());
  const vendors = useMemo(() => vendorsQuery.data ?? [], [vendorsQuery.data]);
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const search0 = useSearch({ strict: false }) as { new?: '1' };
  const [formOpen, setFormOpen] = useState(search0.new === '1');
  const [segment, setSegment] = useState<VendorSegment | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [actionError, setActionError] = useState<string | null>(null);

  const fxSettings = useQuery(fxQ.settings()).data;
  // M8-FX slice 4: the money bar adds foreign bills and payments at their stored rates (`activity.home`).
  const activity = useMemo(
    () =>
      vendorActivity(
        bills.data ?? [],
        billPayments.data ?? [],
        todayIso(),
        fxSettings,
        currencyByContact(vendorsQuery.data),
      ),
    [bills.data, billPayments.data, fxSettings, vendorsQuery.data],
  );

  const setActive = useMutation({
    mutationFn: ({ vendor, active }: { vendor: Vendor; active: boolean }) =>
      ds().setVendorActive(vendor.id, active),
    onSuccess: async (_d, { vendor, active }) => {
      setActionError(null);
      await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`${vendor.displayName} is now ${active ? 'active' : 'inactive'}.`);
    },
    onError: (err, { vendor }) =>
      setActionError(`Couldn’t change ${vendor.displayName}: ${errorMessage(err)}`),
  });

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return vendors.filter(
      (v) =>
        (status === 'all' || (status === 'active' ? v.active : !v.active)) &&
        (!segment || inSegment(activity.byVendor.get(v.id), segment)) &&
        (!s ||
          v.displayName.toLowerCase().includes(s) ||
          v.company?.toLowerCase().includes(s) ||
          v.email?.toLowerCase().includes(s) ||
          v.phone?.includes(s)),
    );
  }, [vendors, search, status, segment, activity]);

  const t = activity.total;
  const h = activity.home;
  const segments: MoneyBarSegment<VendorSegment>[] = [
    {
      id: 'overdue',
      group: 'Unpaid',
      label: 'Overdue',
      amount: h.overdue.amount,
      unconverted: h.overdue.unconverted,
      count: t.overdueCount,
      tone: 'danger',
    },
    {
      id: 'open',
      group: 'Unpaid',
      label: 'Open bills',
      amount: h.open.amount,
      unconverted: h.open.unconverted,
      count: t.openCount,
      tone: 'warning',
    },
    {
      id: 'paid',
      group: 'Paid',
      label: 'Paid last 30 days',
      amount: h.paid.amount,
      unconverted: h.paid.unconverted,
      count: t.paidCount,
      tone: 'positive',
    },
  ];

  // M8-FX: a Currency column while multi-currency is on.
  const showCurrency = showCurrencyPicker(fxSettings);
  const columns = useMemo<ColumnDef<Vendor, unknown>[]>(
    () => [
      {
        id: 'name',
        header: 'Vendor/Company',
        accessorFn: (v) => v.displayName,
        cell: ({ row: { original: v } }) => (
          <div>
            <span className="font-medium text-primary">{v.displayName}</span>
            {v.company && v.company !== v.displayName ? (
              <div className="text-xs text-muted">{v.company}</div>
            ) : null}
            {!v.active ? <div className="text-xs text-subtle">(deleted)</div> : null}
          </div>
        ),
      },
      {
        id: 'phone',
        header: 'Phone',
        accessorFn: (v) => v.phone ?? '',
        cell: (i) => <span className="num">{String(i.getValue())}</span>,
      },
      { id: 'email', header: 'Email', accessorFn: (v) => v.email ?? '' },
      ...(showCurrency
        ? [
            { id: 'currency', header: 'Currency', accessorFn: (v: Vendor) => v.currency } as ColumnDef<
              Vendor,
              unknown
            >,
          ]
        : []),
      {
        id: 'openBalance',
        header: 'Open balance',
        accessorFn: (v) => v.openBalance,
        meta: { align: 'right', width: '150px' },
        cell: ({ row: { original: v } }) => (
          <Money className={cn(inSegment(activity.byVendor.get(v.id), 'overdue') && 'text-danger')}>
            {contactAmountText(v.openBalance, v.currency, fxSettings)}
          </Money>
        ),
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '190px' },
        cell: ({ row: { original: v } }) => (
          <RowAction vendor={v} onActive={(active) => setActive.mutate({ vendor: v, active })} />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activity, showCurrency, fxSettings],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Vendors {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <div className="ml-auto mr-2">
          <ExportMenu resource="vendors" />
        </div>
        <Button variant="primary" onClick={() => setFormOpen(true)}>
          New vendor
        </Button>
      </div>

      <VendorFormSheet
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          if (!o && search0.new) void navigate({ to: '/vendors', search: {}, replace: true });
        }}
        onSaved={(id) => void navigate({ to: '/vendors/$id', params: { id } })}
      />

      {vendorsQuery.isError ? (
        <LoadError className="mt-6" error={vendorsQuery.error} onRetry={() => void vendorsQuery.refetch()} />
      ) : vendorsQuery.isPending ? (
        <Loading label="Loading vendors…" />
      ) : (
        <>
          <MoneyBar className="mt-4" segments={segments} active={segment} onSelect={setSegment} />
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search vendors</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search"
                className="h-8 w-64 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <Select
              aria-label="Status"
              className="w-36"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </Select>
            {segment ? (
              <button
                type="button"
                className="text-sm text-primary hover:underline"
                onClick={() => setSegment(null)}
              >
                Clear filter
              </button>
            ) : null}
          </div>
          <div className="mt-3 max-w-xl">
            <FormAlert>{actionError}</FormAlert>
          </div>
          <div className="mt-3">
            <DataTable
              ariaLabel="Vendors"
              data={rows}
              columns={columns}
              getRowId={(v) => v.id}
              onRowClick={(v) => void navigate({ to: '/vendors/$id', params: { id: v.id } })}
              emptyMessage={
                vendors.length === 0
                  ? 'No vendors yet. Choose New vendor to add one.'
                  : 'No vendors match this view.'
              }
            />
          </div>
        </>
      )}
    </div>
  );
}

export function RowAction({ vendor, onActive }: { vendor: Vendor; onActive: (active: boolean) => void }) {
  const locked = useWriteLock();
  const navigate = useNavigate();
  const owes = vendor.openBalance > 0;
  // M7-3c: off when the engine has no purchase orders.
  const poEnabled = useQuery(q.purchaseOrdersEnabled()).data === true;
  return (
    <div className="inline-flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
      {owes ? (
        <Link
          hidden={locked}
          to="/pay-bills"
          search={{ vendorId: vendor.id }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Make payment
        </Link>
      ) : (
        <Link
          hidden={locked}
          to="/bills/new"
          search={{ vendorId: vendor.id }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Create bill
        </Link>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
          aria-label={`More actions for ${vendor.displayName}`}
        >
          <ChevronDown className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {owes ? (
            <DropdownMenuItem
              onSelect={() => void navigate({ to: '/bills/new', search: { vendorId: vendor.id } })}
            >
              Create bill
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onSelect={() => void navigate({ to: '/expenses/new', search: { vendorId: vendor.id } })}
          >
            Create expense
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void navigate({ to: '/checks/new', search: { vendorId: vendor.id } })}
          >
            Write check
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void navigate({ to: '/vendor-credits/new', search: { vendorId: vendor.id } })}
          >
            Create vendor credit
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!poEnabled}
            onSelect={() => void navigate({ to: '/purchase-orders/new', search: { vendorId: vendor.id } })}
          >
            Create purchase order
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onActive(!vendor.active)}>
            {vendor.active ? 'Make inactive' : 'Make active'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
