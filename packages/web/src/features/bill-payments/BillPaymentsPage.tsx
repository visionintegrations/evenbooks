import { useMemo, useState } from 'react';
import { LIST_LIMIT } from '@/data/types';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { BillPaymentSummary } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

/** M8 P6 (G14): Expenses & Bills → Bill payments. A row opens the bill payment to edit or void it. */
export function BillPaymentsPage() {
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const payments = useQuery(q.billPayments());
  const [search, setSearch] = useState('');

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const all = [...(payments.data ?? [])].sort(
      (a, b) => b.paymentDate.localeCompare(a.paymentDate) || Number(b.id) - Number(a.id),
    );
    if (!s) return all;
    return all.filter(
      (p) =>
        p.vendorName.toLowerCase().includes(s) ||
        p.paymentNo.toLowerCase().includes(s) ||
        formatMoney(p.amount).includes(s),
    );
  }, [payments.data, search]);

  const columns = useMemo<ColumnDef<BillPaymentSummary>[]>(
    () => [
      { header: 'Date', accessorKey: 'paymentDate', cell: ({ row }) => formatDate(row.original.paymentDate) },
      { header: 'No.', accessorKey: 'paymentNo' },
      { header: 'Payee', accessorKey: 'vendorName' },
      { header: 'Payment account', accessorKey: 'paymentAccountName' },
      {
        header: 'Amount',
        accessorKey: 'amount',
        meta: { align: 'right' },
        cell: ({ row }) => <Money>{formatMoney(row.original.amount)}</Money>,
      },
    ],
    [],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Bill payments {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <Button variant="primary" onClick={() => void navigate({ to: '/pay-bills' })}>
          Pay bills
        </Button>
      </div>
      {payments.isError ? (
        <LoadError className="mt-6" error={payments.error} onRetry={() => void payments.refetch()} />
      ) : payments.isPending ? (
        <Loading label="Loading bill payments…" />
      ) : (
        <>
          <div className="mt-4">
            <label className="relative inline-block">
              <span className="sr-only">Search bill payments</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by payee, no. or amount"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
          </div>
          <div className="mt-3">
            <DataTable
              ariaLabel="Bill payments"
              caps={[{ loaded: payments.data?.length ?? 0, cap: LIST_LIMIT, noun: 'bill payments' }]}
              data={rows}
              columns={columns}
              getRowId={(p) => p.id}
              onRowClick={(p) => void navigate({ to: '/bill-payments/$id', params: { id: p.id } })}
              emptyMessage={
                search ? 'No bill payments match.' : 'No bill payments yet. Use Pay bills to pay a bill.'
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
