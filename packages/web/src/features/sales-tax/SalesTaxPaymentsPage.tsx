import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/ui/data-table';
import { Dialog } from '@/components/ui/dialog';
import { Label, Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { TaxDocType, TaxPaymentDoc } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';
import { VoidTaxDocDialog } from './SalesTaxDialogs';
import { SalesTaxHeader } from './SalesTaxHeader';
import { useSalesTaxAbilities } from './use-sales-tax-abilities';
import { periodLabel, REASON_LABEL } from './sales-tax-logic';

const money = (c: number) => formatMoney(c, { symbol: true });

/** Every tax payment and adjustment, newest first, with Void. */
export function SalesTaxPaymentsPage() {
  const locked = useWriteLock();
  const payments = useQuery(q.taxPayments());
  const agencies = useQuery(q.taxAgencies());
  const can = useSalesTaxAbilities();
  const [type, setType] = useState<TaxDocType | ''>('');
  const [agencyId, setAgencyId] = useState('');
  const [showVoided, setShowVoided] = useState(true);
  const [voiding, setVoiding] = useState<TaxPaymentDoc | null>(null);

  const names = useMemo(
    () => Object.fromEntries((agencies.data ?? []).map((a) => [a.id, a.name])),
    [agencies.data],
  );
  const rows = (payments.data ?? []).filter(
    (d) => (!type || d.type === type) && (!agencyId || d.agencyId === agencyId) && (showVoided || !d.voided),
  );
  const canVoid = (d: TaxPaymentDoc) => (d.type === 'payment' ? can.voidPayment : can.voidAdjustment);

  const columns: ColumnDef<TaxPaymentDoc, unknown>[] = [
    {
      id: 'date',
      header: 'Date',
      accessorFn: (d) => d.date,
      meta: { width: '110px' },
      cell: ({ row: { original: d } }) => <span className="num">{formatDate(d.date)}</span>,
    },
    {
      id: 'type',
      header: 'Type',
      accessorFn: (d) => (d.type === 'payment' ? 'Tax payment' : 'Adjustment'),
      meta: { filter: 'choice', width: '110px' },
      cell: ({ row: { original: d } }) => (d.type === 'payment' ? 'Tax payment' : 'Adjustment'),
    },
    { id: 'agency', header: 'Agency', accessorFn: (d) => names[d.agencyId] ?? '' },
    {
      id: 'period',
      header: 'Period',
      accessorFn: (d) => d.periodStart,
      cell: ({ row: { original: d } }) => <span className="num">{periodLabel(d)}</span>,
    },
    {
      id: 'detail',
      header: 'Ref no. / reason',
      accessorFn: (d) => (d.type === 'payment' ? d.referenceNo : d.reason ? REASON_LABEL[d.reason] : ''),
    },
    {
      id: 'amount',
      header: 'Amount',
      accessorFn: (d) => d.amount,
      meta: { align: 'right', width: '130px' },
      cell: ({ row: { original: d } }) => <Money>{money(d.amount)}</Money>,
    },
    {
      id: 'status',
      header: 'Status',
      accessorFn: (d) => (d.voided ? 'Voided' : 'Posted'),
      meta: { filter: 'choice', width: '100px' },
      cell: ({ row: { original: d } }) =>
        d.voided ? (
          <Badge tone="neutral" title={d.voidReason || undefined}>
            Voided
          </Badge>
        ) : (
          <Badge tone="positive">Posted</Badge>
        ),
    },
    {
      id: 'action',
      header: 'Action',
      enableSorting: false,
      meta: { align: 'right', width: '90px' },
      cell: ({ row: { original: d } }) =>
        !d.voided && canVoid(d) ? (
          <button
            hidden={locked}
            type="button"
            className="text-sm font-medium text-primary hover:underline"
            onClick={() => setVoiding(d)}
            aria-label={`Void ${d.type} of ${money(d.amount)} on ${formatDate(d.date)}`}
          >
            Void
          </button>
        ) : null,
    },
  ];

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <SalesTaxHeader />
      {payments.isError ? (
        <LoadError className="mt-6" error={payments.error} onRetry={() => void payments.refetch()} />
      ) : payments.isPending ? (
        <Loading label="Loading payments…" />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <div>
              <Label htmlFor="stp-type">Type</Label>
              <Select id="stp-type" value={type} onChange={(e) => setType(e.target.value as TaxDocType | '')}>
                <option value="">All</option>
                <option value="payment">Tax payments</option>
                <option value="adjustment">Adjustments</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="stp-agency">Agency</Label>
              <Select id="stp-agency" value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
                <option value="">All agencies</option>
                {(agencies.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </div>
            <label className="flex items-center gap-2 pb-1.5 text-sm">
              <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
              Show voided
            </label>
          </div>
          <div className="mt-3">
            {(payments.data ?? []).length === 0 ? (
              <div className="rounded-md border border-border bg-surface px-6 py-12 text-center">
                <p className="font-medium">No tax payments yet</p>
                <p className="mt-1 text-sm text-muted">
                  Payments and adjustments you record from an agency’s return show up here.
                </p>
              </div>
            ) : (
              <DataTable
                ariaLabel="Tax payments and adjustments"
                data={rows}
                columns={columns}
                getRowId={(d) => d.id}
                emptyMessage="Nothing matches these filters."
              />
            )}
          </div>
        </>
      )}
      <Dialog open={voiding !== null} onOpenChange={(open) => !open && setVoiding(null)}>
        {voiding ? <VoidTaxDocDialog doc={voiding} onDone={() => setVoiding(null)} /> : null}
      </Dialog>
    </div>
  );
}
