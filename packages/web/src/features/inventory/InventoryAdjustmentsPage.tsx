import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { adjustmentQueries } from '@/data/inventory-adjustments';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';

/** Inventory qty adjustments: every saved adjustment, newest first; each opens read-only with Void. */
export function InventoryAdjustmentsPage() {
  const list = useQuery(adjustmentQueries.list());
  const items = useQuery(q.items());
  const sample = useIsSampleData();
  const can = useCan();
  const names = useMemo(() => new Map((items.data ?? []).map((i) => [i.id, i.name])), [items.data]);

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <div>
          <Link to="/products" className="text-sm font-medium text-primary hover:underline">
            Products and services
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">
            Inventory qty adjustments {sample ? <Badge tone="warning">Sample data</Badge> : null}
          </h1>
        </div>
        {can('InventoryAdjustment', 'Create') ? (
          <Button variant="primary" asChild>
            <Link to="/inventory-adjustments/new">New adjustment</Link>
          </Button>
        ) : null}
      </div>

      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading adjustments…" />
      ) : (
        <div className="mt-4 relative overflow-x-auto rounded-md border border-border bg-surface">
          <table
            className="w-full min-w-[900px] border-collapse text-sm"
            aria-label="Inventory qty adjustments"
          >
            <thead>
              <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
                <th className="h-9 px-3">Date</th>
                <th className="px-3">Reference no.</th>
                <th className="px-3">Product</th>
                <th className="px-3 text-right">Change in qty</th>
                <th className="px-3 text-right">Value</th>
                <th className="px-3">Account</th>
                <th className="px-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-8 text-center text-muted">
                    No adjustments yet. Record a stock count, damaged goods or a correction with New
                    adjustment.
                  </td>
                </tr>
              ) : (
                list.data.map((a) => (
                  <tr key={a.id} className="border-b border-border last:border-b-0">
                    <td className="px-3 py-2">
                      <Link
                        to="/inventory-adjustments/$id"
                        params={{ id: a.id }}
                        className="font-medium text-primary hover:underline"
                      >
                        {formatDate(a.date)}
                      </Link>
                    </td>
                    <td className="px-3">{a.referenceNo}</td>
                    <td className="px-3">{a.itemName || names.get(a.itemId) || ''}</td>
                    <td className="num px-3 text-right">
                      {a.quantityChange > 0 ? `+${a.quantityChange}` : a.quantityChange}
                    </td>
                    <td className="num px-3 text-right">
                      {a.type === 'decrement' && a.value === 0
                        ? a.status === 'voided'
                          ? ''
                          : 'Average cost'
                        : formatMoney(a.type === 'decrement' ? -a.value : a.value)}
                    </td>
                    <td className="px-3">{a.adjustmentAccountName}</td>
                    <td className="px-3">
                      {a.status === 'voided' ? (
                        <Badge tone="danger">Voided</Badge>
                      ) : a.status === 'draft' ? (
                        <Badge tone="neutral">Draft</Badge>
                      ) : (
                        <Badge tone="positive">Posted</Badge>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
