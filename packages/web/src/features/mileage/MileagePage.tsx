/**
 * Mileage (Expenses & Bills → Mileage, `/mileage`): the trips list with filters and server paging, and the
 * Vehicles tab (`?tab=vehicles`). Trips post nothing to the books; the deduction is business miles × the
 * standard rate in force on the trip date (design/m7-po-1099-mileage.md).
 */
import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DataTable } from '@/components/ui/data-table';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { mileageQ, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Trip, TripBillingStatus, TripColumn, TripPurposeType, TripQuery, Vehicle } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import type { ColumnFilter } from '@/lib/column-filters';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { formatMiles } from '@/lib/scaled';
import {
  BILLING_LABEL,
  mileageAbilities,
  NO_BILLABLE_RATE_HINT,
  NOT_PRICED_HINT,
  NO_RATE_HINT,
  PURPOSE_LABEL,
  TRIPS_PAGE_SIZE,
} from './mileage-logic';
import { TripFormSheet } from './TripFormSheet';
import { VehicleFormSheet } from './VehicleFormSheet';

export type MileageTab = 'trips' | 'vehicles';

const PURPOSE_CHOICES = Object.entries(PURPOSE_LABEL).map(([value, label]) => ({ value, label }));
const BILLING_CHOICES = (Object.keys(BILLING_LABEL) as TripBillingStatus[]).map((value) => ({
  value,
  label: BILLING_LABEL[value] || 'Not billable',
}));

export function MileagePage() {
  const search = useSearch({ strict: false }) as { tab?: MileageTab };
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const tab: MileageTab = search.tab === 'vehicles' ? 'vehicles' : 'trips';
  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">
        Mileage {sample ? <Badge tone="warning">Sample data</Badge> : null}
      </h1>
      <Tabs
        value={tab}
        onValueChange={(t) =>
          void navigate({
            to: '/mileage',
            search: t === 'vehicles' ? { tab: 'vehicles' } : {},
            replace: true,
          })
        }
        className="mt-3"
      >
        <TabsList aria-label="Mileage">
          <TabsTrigger value="trips">Trips</TabsTrigger>
          <TabsTrigger value="vehicles">Vehicles</TabsTrigger>
        </TabsList>
        <TabsContent value="trips" className="pt-4">
          <TripsTab />
        </TabsContent>
        <TabsContent value="vehicles" className="pt-4">
          <VehiclesTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ---------------------------------- trips --------------------------------- */

function TripsTab() {
  const can = mileageAbilities(useCan());
  const queryClient = useQueryClient();
  const toast = useToast();
  const vehicles = useQuery(mileageQ.vehicles());
  const customers = useQuery(q.customers());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [purposeType, setPurposeType] = useState<TripPurposeType | ''>('');
  const [customerId, setCustomerId] = useState('');
  const [page, setPage] = useState(1);
  // Column sort and filters go to the engine, which applies them to every trip before cutting the page.
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<Record<string, ColumnFilter>>({});
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Trip | null>(null);

  const query: TripQuery = {
    from: from || undefined,
    to: to || undefined,
    vehicleId: vehicleId || undefined,
    purposeType: purposeType || undefined,
    customerId: customerId || undefined,
    sort: sorting[0]?.id as TripColumn | undefined,
    direction: sorting[0]?.desc ? 'desc' : 'asc',
    columnFilters,
    page,
    pageSize: TRIPS_PAGE_SIZE,
  };
  // The previous page stays on screen while the next one loads (paging, filters).
  const trips = useQuery({ ...mileageQ.trips(query), placeholderData: keepPreviousData });
  const filter =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setter(v);
      setPage(1);
    };

  const openForm = (t: Trip | null) => {
    setEditing(t);
    setFormOpen(true);
  };

  const remove = async (t: Trip) => {
    if (!window.confirm(`Delete the ${formatDate(t.tripDate)} trip (${formatMiles(t.miles)} mi)?`)) return;
    try {
      await ds().deleteTrip(t.id);
      await queryClient.invalidateQueries({ queryKey: ['mileage'] });
      toast('Trip deleted.');
    } catch (err) {
      toast(errorMessage(err));
    }
  };

  const columns = useMemo<ColumnDef<Trip, unknown>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        accessorFn: (t) => t.tripDate,
        meta: { filter: 'date' },
        cell: ({ row: { original: t } }) => <span className="num">{formatDate(t.tripDate)}</span>,
      },
      { id: 'vehicle', header: 'Vehicle', accessorFn: (t) => t.vehicleName, meta: { filter: 'text' } },
      {
        id: 'purposeType',
        header: 'Purpose type',
        accessorFn: (t) => PURPOSE_LABEL[t.purposeType],
        meta: { filter: 'choice', choices: PURPOSE_CHOICES },
      },
      {
        id: 'miles',
        header: 'Miles',
        accessorFn: (t) => t.miles,
        meta: { align: 'right', width: '100px', filter: 'number' },
        cell: ({ row: { original: t } }) => <span className="num">{formatMiles(t.miles)}</span>,
      },
      { id: 'purpose', header: 'Purpose', accessorFn: (t) => t.purpose, meta: { filter: 'text' } },
      {
        id: 'customer',
        header: 'Customer',
        accessorFn: (t) => t.customerName,
        meta: { filter: 'text' },
        cell: ({ row: { original: t } }) =>
          t.customerId ? (
            <span>
              {t.customerName}
              {t.billable ? (
                <Badge tone="neutral" className="ml-2">
                  Billable
                </Badge>
              ) : null}
            </span>
          ) : null,
      },
      {
        // M7-3d-c: where a billable trip is in billing (read from its billable charge).
        id: 'billing',
        header: 'Billing',
        accessorFn: (t) => BILLING_LABEL[t.billingStatus],
        meta: { width: '150px', filter: 'choice', choices: BILLING_CHOICES },
        cell: ({ row: { original: t } }) =>
          t.billingStatus === 'billed' ? (
            <Badge tone="positive">{BILLING_LABEL.billed}</Badge>
          ) : t.billingStatus === 'no_rate' ? (
            <span
              className="inline-flex items-center gap-1 text-xs text-subtle"
              title={NO_BILLABLE_RATE_HINT}
            >
              <Info className="size-3.5" aria-hidden />
              <span>{BILLING_LABEL.no_rate}</span>
              <span className="sr-only">. {NO_BILLABLE_RATE_HINT}</span>
            </span>
          ) : t.billingStatus === 'not_priced' ? (
            <span className="inline-flex items-center gap-1 text-xs text-subtle" title={NOT_PRICED_HINT}>
              <Info className="size-3.5" aria-hidden />
              <span>{BILLING_LABEL.not_priced}</span>
              <span className="sr-only">. {NOT_PRICED_HINT}</span>
            </span>
          ) : t.billingStatus === 'unbilled' ? (
            <span className="text-xs text-muted">
              {BILLING_LABEL.unbilled}
              {t.billableAmount !== null ? <> · {formatMoney(t.billableAmount)}</> : null}
            </span>
          ) : null,
      },
      {
        id: 'deduction',
        header: 'Deduction',
        accessorFn: (t) => t.deduction ?? -1,
        meta: { align: 'right', width: '130px', filter: 'money' },
        cell: ({ row: { original: t } }) =>
          t.deduction !== null ? (
            <Money>{formatMoney(t.deduction)}</Money>
          ) : t.purposeType === 'business' ? (
            <span className="inline-flex items-center gap-1 text-xs text-subtle" title={NO_RATE_HINT}>
              <Info className="size-3.5" aria-hidden />
              <span>No rate</span>
              <span className="sr-only">. {NO_RATE_HINT}</span>
            </span>
          ) : null,
      },
      ...(can.manage
        ? [
            {
              id: 'actions',
              header: () => <span className="sr-only">Actions</span>,
              enableSorting: false,
              meta: { align: 'right', width: '140px' },
              cell: ({ row: { original: t } }) => (
                <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit trip ${t.tripDate}`}
                    onClick={() => openForm(t)}
                  >
                    Edit
                  </Button>
                  {/* A billed trip can't be deleted until its invoice is voided (TRIP_BILLED). */}
                  {t.billingStatus === 'billed' ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete trip ${t.tripDate}`}
                      onClick={() => void remove(t)}
                    >
                      Delete
                    </Button>
                  )}
                </span>
              ),
            } satisfies ColumnDef<Trip, unknown>,
          ]
        : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [can.manage],
  );

  const rows = trips.data?.rows ?? [];
  const noRate = rows.some((t) => t.purposeType === 'business' && t.deduction === null);
  const filtered = Boolean(from || to || vehicleId || purposeType || customerId);

  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="trips-from">From</Label>
          <Input id="trips-from" type="date" value={from} onChange={(e) => filter(setFrom)(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="trips-to">To</Label>
          <Input id="trips-to" type="date" value={to} onChange={(e) => filter(setTo)(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="trips-vehicle">Vehicle</Label>
          <Select
            id="trips-vehicle"
            className="w-44"
            value={vehicleId}
            onChange={(e) => filter(setVehicleId)(e.target.value)}
          >
            <option value="">All vehicles</option>
            {(vehicles.data ?? []).map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="trips-purpose-type">Purpose type</Label>
          <Select
            id="trips-purpose-type"
            className="w-36"
            value={purposeType}
            onChange={(e) => filter(setPurposeType)(e.target.value as TripPurposeType | '')}
          >
            <option value="">All</option>
            <option value="business">Business</option>
            <option value="personal">Personal</option>
          </Select>
        </div>
        <div className="w-60">
          <Label htmlFor="trips-customer">Customer</Label>
          <Combobox
            id="trips-customer"
            ariaLabel="Customer filter"
            placeholder="All customers"
            options={[
              { value: '', label: 'All customers' },
              ...(customers.data ?? []).map((c) => ({ value: c.id, label: c.displayName })),
            ]}
            value={customerId}
            onChange={filter(setCustomerId)}
          />
        </div>
        {can.manage ? (
          <Button variant="primary" className="ml-auto" onClick={() => openForm(null)}>
            Add trip
          </Button>
        ) : null}
      </div>

      <TripFormSheet open={formOpen} onOpenChange={setFormOpen} trip={editing} />

      {noRate ? (
        <p className="mt-3 text-sm text-muted" role="status">
          Business trips marked “No rate” have no deduction yet: no mileage rate starts on or before their
          date.{' '}
          <Link to="/settings" search={{ tab: 'expenses' }} className="text-primary hover:underline">
            Mileage rates
          </Link>
        </p>
      ) : null}

      <div className="mt-3">
        {trips.isError ? (
          <LoadError error={trips.error} onRetry={() => void trips.refetch()} />
        ) : trips.isPending ? (
          <Loading label="Loading trips…" />
        ) : (
          <DataTable
            ariaLabel="Trips"
            data={rows}
            columns={columns}
            getRowId={(t) => t.id}
            onRowClick={can.manage ? (t) => openForm(t) : undefined}
            serverPage={{
              page: trips.data.page,
              pageSize: trips.data.pageSize,
              total: trips.data.total,
              onPage: setPage,
              view: {
                sorting,
                onSortingChange: (next) => {
                  setSorting(next);
                  setPage(1);
                },
                filters: columnFilters,
                onFiltersChange: (next) => {
                  setColumnFilters(next);
                  setPage(1);
                },
              },
            }}
            emptyMessage={
              filtered
                ? 'No trips match these filters.'
                : 'No trips yet. Log the miles you drive for work to track your mileage deduction.'
            }
          />
        )}
      </div>
    </>
  );
}

/* -------------------------------- vehicles -------------------------------- */

function VehiclesTab() {
  const can = mileageAbilities(useCan());
  const queryClient = useQueryClient();
  const toast = useToast();
  const vehicles = useQuery(mileageQ.vehicles());
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const openForm = (v: Vehicle | null) => {
    setEditing(v);
    setFormOpen(true);
  };

  const setActive = async (v: Vehicle, active: boolean) => {
    setNotice(null);
    try {
      await ds().saveVehicle(v.id, { name: v.name, description: v.description, active });
      await queryClient.invalidateQueries({ queryKey: ['mileage'] });
      toast(`${v.name} is now ${active ? 'active' : 'inactive'}.`);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const remove = async (v: Vehicle) => {
    setNotice(null);
    if (!window.confirm(`Delete the vehicle “${v.name}”?`)) return;
    try {
      await ds().deleteVehicle(v.id);
      await queryClient.invalidateQueries({ queryKey: ['mileage'] });
      toast(`Vehicle “${v.name}” deleted.`);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const columns = useMemo<ColumnDef<Vehicle, unknown>[]>(
    () => [
      {
        id: 'name',
        header: 'Name',
        accessorFn: (v) => v.name,
        cell: ({ row: { original: v } }) => <span className="font-medium">{v.name}</span>,
      },
      { id: 'description', header: 'Description', accessorFn: (v) => v.description },
      {
        id: 'status',
        header: 'Status',
        accessorFn: (v) => (v.active ? 'Active' : 'Inactive'),
        cell: ({ row: { original: v } }) => (
          <Badge tone={v.active ? 'positive' : 'neutral'}>{v.active ? 'Active' : 'Inactive'}</Badge>
        ),
      },
      ...(can.manage
        ? [
            {
              id: 'actions',
              header: () => <span className="sr-only">Actions</span>,
              enableSorting: false,
              meta: { align: 'right', width: '260px' },
              cell: ({ row: { original: v } }) => (
                <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="ghost" aria-label={`Edit ${v.name}`} onClick={() => openForm(v)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void setActive(v, !v.active)}>
                    {v.active ? 'Make inactive' : 'Make active'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${v.name}`}
                    onClick={() => void remove(v)}
                  >
                    Delete
                  </Button>
                </span>
              ),
            } satisfies ColumnDef<Vehicle, unknown>,
          ]
        : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [can.manage],
  );

  return (
    <>
      {can.manage ? (
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => openForm(null)}>
            Add vehicle
          </Button>
        </div>
      ) : null}
      <VehicleFormSheet open={formOpen} onOpenChange={setFormOpen} vehicle={editing} />
      {notice ? (
        <p role="alert" className="mt-3 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
      <div className="mt-3">
        {vehicles.isError ? (
          <LoadError error={vehicles.error} onRetry={() => void vehicles.refetch()} />
        ) : vehicles.isPending ? (
          <Loading label="Loading vehicles…" />
        ) : (
          <DataTable
            ariaLabel="Vehicles"
            data={vehicles.data}
            columns={columns}
            getRowId={(v) => v.id}
            onRowClick={can.manage ? (v) => openForm(v) : undefined}
            emptyMessage="No vehicles yet. Add the vehicles you drive for work, then log trips with them."
          />
        )}
      </div>
    </>
  );
}
