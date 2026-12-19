import { Badge } from '@/components/ui/misc';
import type { TaxFormBox, Vendor1099DetailRow, Vendor1099Summary } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { DOCUMENT_LABELS, EXCLUSION_LABELS } from './vendor-1099-logic';

const money = (c: number) => formatMoney(c, { symbol: true, thousands: false });

/** Vendors x boxes. Only boxes with an amount (or a mapping) are shown, to keep the table readable. */
export function SummaryTable({
  summary,
  boxes,
  label = '1099 summary',
}: {
  summary: Vendor1099Summary;
  boxes: TaxFormBox[];
  label?: string;
}) {
  const shown = boxes.filter((b) => summary.totals.boxes[b.code] || boxes.length <= 3);
  const cols = shown.length ? shown : boxes.slice(0, 1);
  if (!summary.vendors.length) {
    return (
      <p className="rounded-md border border-border bg-surface px-4 py-6 text-center text-sm text-muted">
        {summary.include === 'above_threshold'
          ? 'No tracked vendor reached a reporting threshold for this year.'
          : 'No vendors are tracked for 1099 yet. Turn on “Track payments for 1099” on a vendor.'}
      </p>
    );
  }
  return (
    <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full text-sm" aria-label={label}>
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Vendor</th>
            <th className="px-3 py-2 font-medium">Tax ID</th>
            {cols.map((b) => (
              <th key={b.code} className="px-3 py-2 text-right font-medium" title={b.name}>
                {b.code}
              </th>
            ))}
            <th className="px-3 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {summary.vendors.map((v) => (
            <tr key={v.vendorId} className="border-b border-border last:border-0">
              <td className="px-3 py-2">
                {v.vendorName}
                {!v.aboveThreshold ? <span className="ml-2 text-xs text-muted">below threshold</span> : null}
              </td>
              <td className="num px-3 py-2">
                {v.missingTaxId ? <Badge className="text-danger">Missing</Badge> : v.taxIdMasked}
              </td>
              {cols.map((b) => (
                <td key={b.code} className="num px-3 py-2 text-right">
                  {money(v.boxes[b.code] ?? 0)}
                </td>
              ))}
              <td className="num px-3 py-2 text-right font-medium">{money(v.total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-border font-semibold">
          <tr>
            <td className="px-3 py-2">Total</td>
            <td />
            {cols.map((b) => (
              <td key={b.code} className="num px-3 py-2 text-right">
                {money(summary.totals.boxes[b.code] ?? 0)}
              </td>
            ))}
            <td className="num px-3 py-2 text-right">{money(summary.totals.total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function DetailTable({
  rows,
  label,
  excluded,
}: {
  rows: Vendor1099DetailRow[];
  label: string;
  excluded?: boolean;
}) {
  if (!rows.length) return <p className="text-sm text-muted">Nothing to show.</p>;
  return (
    <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full text-sm" aria-label={label}>
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Date</th>
            <th className="px-3 py-2 font-medium">Vendor</th>
            <th className="px-3 py-2 font-medium">Transaction</th>
            <th className="px-3 py-2 font-medium">No.</th>
            <th className="px-3 py-2 font-medium">Account</th>
            <th className="px-3 py-2 font-medium">Box</th>
            {excluded ? <th className="px-3 py-2 font-medium">Why it doesn’t count</th> : null}
            <th className="px-3 py-2 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border last:border-0">
              <td className="px-3 py-2">{formatDate(r.date)}</td>
              <td className="px-3 py-2">{r.vendorName}</td>
              <td className="px-3 py-2">
                {DOCUMENT_LABELS[r.documentType] ?? r.documentType}
                {r.billNumber ? <span className="text-muted"> (bill {r.billNumber})</span> : null}
              </td>
              <td className="px-3 py-2">{r.documentNumber}</td>
              <td className="px-3 py-2">{r.accountName}</td>
              <td className="px-3 py-2">{r.box}</td>
              {excluded ? (
                <td className="px-3 py-2">{EXCLUSION_LABELS[r.reason ?? ''] ?? r.reason}</td>
              ) : null}
              <td className="num px-3 py-2 text-right">{money(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
