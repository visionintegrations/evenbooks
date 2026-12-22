/** Reconcile register table: one checkbox per row (cleared), select all, feed marker. */
import { Checkbox } from '@/components/ui/checkbox';
import { Money } from '@/components/ui/misc';
import type { ReconcileRow } from '@/data/banking/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { sideLabels } from './reconcile-math';

export function ReconcileTable({
  accountType,
  rows,
  checked,
  onToggle,
  onToggleAll,
}: {
  accountType: string;
  rows: ReconcileRow[];
  checked: ReadonlySet<string>;
  onToggle: (key: string, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
}) {
  const labels = sideLabels(accountType);
  const n = rows.filter((r) => checked.has(r.key)).length;
  const all = rows.length > 0 && n === rows.length;
  return (
    <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full border-collapse text-sm" aria-label="Transactions to reconcile">
        <thead>
          <tr className="border-b border-border bg-surface-2 text-xs font-semibold uppercase tracking-wide text-muted">
            <th scope="col" className="h-9 px-3 text-left">
              Date
            </th>
            <th scope="col" className="px-3 text-left">
              Type
            </th>
            <th scope="col" className="px-3 text-left">
              Ref no.
            </th>
            <th scope="col" className="px-3 text-left">
              Payee / Memo
            </th>
            <th scope="col" className="w-32 px-3 text-right">
              {labels.paymentColumn}
            </th>
            <th scope="col" className="w-32 px-3 text-right">
              {labels.depositColumn}
            </th>
            <th scope="col" className="w-12 px-3 text-center">
              <Checkbox
                aria-label="Select all"
                checked={all ? true : n > 0 ? 'indeterminate' : false}
                disabled={!rows.length}
                onCheckedChange={(v) => onToggleAll(v === true)}
              />
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-3 py-10 text-center text-muted">
                No transactions in this period.
              </td>
            </tr>
          ) : (
            rows.map((r) => {
              const amount = r.payment || r.deposit;
              return (
                <tr
                  key={r.key}
                  data-state={checked.has(r.key) ? 'selected' : undefined}
                  className="border-b border-border last:border-b-0 hover:bg-surface-hover data-[state=selected]:bg-primary-soft/60"
                >
                  <td className="num px-3 py-2">{formatDate(r.date)}</td>
                  <td className="px-3 py-2">{r.type}</td>
                  <td className="px-3 py-2">{r.refNo}</td>
                  <td className="px-3 py-2">
                    {r.payee ? (
                      <>
                        <span className="font-medium">{r.payee}</span>
                        {r.memo ? <span className="text-muted"> · {r.memo}</span> : null}
                      </>
                    ) : (
                      r.memo
                    )}
                    {r.fromFeed ? (
                      <span
                        className="ml-2 rounded bg-surface-hover px-1 text-[11px] text-muted"
                        title="Added from the bank feed"
                      >
                        Bank feed
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">{r.payment ? <Money>{formatMoney(r.payment)}</Money> : null}</td>
                  <td className="px-3 py-2">{r.deposit ? <Money>{formatMoney(r.deposit)}</Money> : null}</td>
                  <td className="px-3 py-2 text-center">
                    <Checkbox
                      aria-label={`Cleared: ${r.type} ${r.memo} ${formatMoney(amount)}`}
                      checked={checked.has(r.key)}
                      onCheckedChange={(v) => onToggle(r.key, v === true)}
                    />
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
