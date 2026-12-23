import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { ITEM_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import { LIST_LIMIT, type Item, type ItemType } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { formatMoney } from '@/lib/money';
import { ExportMenu } from '@/features/export/ExportMenu';
import { useCan } from '@/lib/permissions';
import { useWriteLock } from '@/lib/write-lock';
import { ProductFormDialog } from './ProductFormDialog';
import { filterItems, ITEM_TYPE_LABELS, type ItemStatusFilter } from './product-schema';

const qty = (n: number | null) =>
  n === null ? '' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(n);

/** Products and services (spec 4.3): Name, SKU, Type, Sales description, Sales price, Cost, Taxable, Qty on hand. */
export function ProductsPage() {
  const locked = useWriteLock();
  const items = useQuery(q.items());
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const navigate = useNavigate();
  const canAdjust = useCan()('InventoryAdjustment', 'Create');
  const search0 = useSearch({ strict: false }) as { new?: '1' };
  const [status, setStatus] = useState<ItemStatusFilter>('active');
  const [type, setType] = useState<ItemType | 'all'>('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Item | null>(null);
  const [formOpen, setFormOpen] = useState(search0.new === '1');
  const [actionError, setActionError] = useState<string | null>(null);

  // "+ New → Add product/service" while already on this page.
  useEffect(() => {
    if (search0.new === '1') {
      setEditing(null);
      setFormOpen(true);
    }
  }, [search0.new]);

  // M8 P6: `/products/$id` (a search result) opens that product's edit form once the list loads.
  const routeId = (useParams({ strict: false }) as { id?: string }).id;
  const [openedId, setOpenedId] = useState<string | null>(null);
  useEffect(() => {
    const hit = routeId && routeId !== openedId ? items.data?.find((i) => i.id === routeId) : undefined;
    if (!hit) return;
    setOpenedId(routeId!);
    setEditing(hit);
    setFormOpen(true);
  }, [routeId, openedId, items.data]);

  const all = useMemo(() => items.data ?? [], [items.data]);
  const rows = useMemo(() => filterItems(all, { status, type, search }), [all, status, type, search]);

  const openForm = useCallback((i: Item | null) => {
    setEditing(i);
    setFormOpen(true);
  }, []);

  const setActive = useCallback(
    async (i: Item, active: boolean) => {
      setActionError(null);
      try {
        await ds().setItemActive(i.id, active);
        await Promise.all(ITEM_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        toast(`${i.name} is now ${active ? 'active' : 'inactive'}.`);
      } catch (err) {
        setActionError(`Couldn’t change ${i.name}: ${errorMessage(err)}`);
      }
    },
    [queryClient, toast],
  );

  // Memoised: a new cell function remounts the cell, which would close an open row menu.
  const columns = useMemo<ColumnDef<Item, unknown>[]>(
    () => [
      {
        id: 'name',
        header: 'Name',
        accessorFn: (i) => i.name,
        meta: { filter: 'text' },
        cell: ({ row: { original: i } }) => (
          <>
            {i.name}
            {!i.active ? (
              <Badge tone="neutral" className="ml-2">
                Inactive
              </Badge>
            ) : null}
          </>
        ),
      },
      { id: 'sku', header: 'SKU', accessorFn: (i) => i.sku, meta: { filter: 'text' } },
      { id: 'type', header: 'Type', accessorFn: (i) => ITEM_TYPE_LABELS[i.type], meta: { filter: 'choice' } },
      {
        id: 'description',
        header: 'Sales description',
        accessorFn: (i) => i.salesDescription,
        meta: { filter: 'text' },
        cell: ({ row: { original: i } }) => (
          <span className="block max-w-48 truncate" title={i.salesDescription}>
            {i.salesDescription}
          </span>
        ),
      },
      // A blank cell is `undefined`: it matches no amount range and sorts last.
      {
        id: 'price',
        header: 'Sales price',
        accessorFn: (i) => (i.sellable ? (i.salesPrice ?? undefined) : undefined),
        sortUndefined: 'last',
        meta: { align: 'right', filter: 'money' },
        cell: ({ row: { original: i } }) => (
          <span className="num">{i.sellable && i.salesPrice !== null ? formatMoney(i.salesPrice) : ''}</span>
        ),
      },
      {
        id: 'cost',
        header: 'Cost',
        accessorFn: (i) => (i.purchasable ? (i.cost ?? undefined) : undefined),
        sortUndefined: 'last',
        meta: { align: 'right', filter: 'money' },
        cell: ({ row: { original: i } }) => (
          <span className="num">{i.purchasable && i.cost !== null ? formatMoney(i.cost) : ''}</span>
        ),
      },
      {
        id: 'taxable',
        header: 'Taxable',
        accessorFn: (i) => (i.sellable && i.salesTaxRateId ? 'Yes' : ''),
        meta: { filter: 'choice' },
      },
      {
        id: 'qty',
        header: 'Qty on hand',
        accessorFn: (i) => i.qtyOnHand ?? undefined,
        sortUndefined: 'last',
        meta: { align: 'right', filter: 'number' },
        cell: ({ row: { original: i } }) => <span className="num">{qty(i.qtyOnHand)}</span>,
      },
      {
        id: 'reorder',
        header: 'Reorder point',
        accessorFn: (i) => (i.type === 'inventory' ? (i.reorderPoint ?? undefined) : undefined),
        sortUndefined: 'last',
        meta: { align: 'right', filter: 'number' },
        cell: ({ row: { original: i } }) => (
          <span className="num">{i.type === 'inventory' ? qty(i.reorderPoint) : ''}</span>
        ),
      },
      {
        id: 'action',
        header: 'Action',
        meta: { align: 'right', width: '8rem' },
        cell: ({ row: { original: i } }) => (
          <div className="inline-flex items-center">
            <button
              hidden={locked}
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              onClick={() => openForm(i)}
              aria-label={`Edit ${i.name}`}
            >
              Edit
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger
                className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                aria-label={`More actions for ${i.name}`}
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {i.type === 'inventory' && i.active && canAdjust ? (
                  <DropdownMenuItem
                    onSelect={() =>
                      void navigate({ to: '/inventory-adjustments/new', search: { itemId: i.id } })
                    }
                  >
                    Adjust quantity
                  </DropdownMenuItem>
                ) : null}
                {i.active ? (
                  <DropdownMenuItem onSelect={() => void setActive(i, false)}>Make inactive</DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => void setActive(i, true)}>Make active</DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [canAdjust, navigate, openForm, setActive, locked],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Products and services {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <div className="ml-auto flex items-center gap-3">
          <ExportMenu resource="items" />
          <Link to="/inventory-adjustments" className="text-sm font-medium text-primary hover:underline">
            Qty adjustments
          </Link>
          <Button variant="primary" aria-label="New product or service" onClick={() => openForm(null)}>
            New
          </Button>
        </div>
      </div>

      {items.isError ? (
        <LoadError className="mt-6" error={items.error} onRetry={() => void items.refetch()} />
      ) : items.isPending ? (
        <Loading label="Loading products and services…" />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search products and services</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, SKU or description"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <Select
              aria-label="Status"
              className="w-36"
              value={status}
              onChange={(e) => setStatus(e.target.value as ItemStatusFilter)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </Select>
            <Select
              aria-label="Type"
              className="w-44"
              value={type}
              onChange={(e) => setType(e.target.value as ItemType | 'all')}
            >
              <option value="all">All types</option>
              <option value="inventory">Inventory</option>
              <option value="non-inventory">Non-inventory</option>
              <option value="service">Service</option>
            </Select>
          </div>
          <div className="mt-3 max-w-xl">
            <FormAlert>{actionError}</FormAlert>
          </div>
          <div className="mt-3">
            <DataTable
              ariaLabel="Products and services"
              tableClassName="min-w-[1100px]"
              data={rows}
              columns={columns}
              getRowId={(i) => i.id}
              rowProps={(i) => ({ className: i.active ? undefined : 'text-muted' })}
              pager={false}
              caps={[true, false].map((active) => ({
                loaded: all.filter((i) => i.active === active).length,
                cap: LIST_LIMIT,
                noun: `${active ? 'active' : 'inactive'} products and services`,
              }))}
              emptyMessage={
                all.length === 0
                  ? 'No products or services yet. Add the things you sell and buy.'
                  : 'No products or services match this view.'
              }
            />
          </div>
        </>
      )}
      <ProductFormDialog
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          // Closing drops `?new=1` or the `/$id` of a search result, so the same result opens again.
          if (!o && (search0.new || routeId)) void navigate({ to: '/products', search: {}, replace: true });
        }}
        item={editing}
      />
    </div>
  );
}
