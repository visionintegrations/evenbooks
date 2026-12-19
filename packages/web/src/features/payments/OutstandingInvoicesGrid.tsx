import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import type { OpenInvoice } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { moneyIn } from '@/lib/fx';
import type { Allocation } from './payment-allocation';

const money = (cents: number) => formatMoney(cents);

export type GridState =
  | { kind: 'no-customer' }
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown; onRetry: () => void }
  | { kind: 'ready' };

/**
 * Receive payment grid 1, "Outstanding transactions" (spec 3.4). Its own component so a Credits grid (grid 2) can sit
 * below it without changing it. `texts` holds the typed Payment per invoice id.
 */
export function OutstandingInvoicesGrid({
  state,
  invoices,
  alloc,
  texts,
  onTextsChange,
  onToggle,
  readOnly = false,
  homeCurrency,
}: {
  state: GridState;
  invoices: OpenInvoice[];
  alloc: Allocation;
  texts: Record<string, string>;
  onTextsChange: (texts: Record<string, string>) => void;
  onToggle: (inv: OpenInvoice, checked: boolean) => void;
  readOnly?: boolean;
  /**
   * fx-3b: a foreign payment's home currency. Adds "Open balance (USD)" from the engine's `due_amount_home`; unset
   * (home payment, multi-currency off) leaves the grid exactly as before.
   */
  homeCurrency?: string;
}) {
  const cols = homeCurrency ? 7 : 6;
  return (
    <>
      <h2 className="mt-6 text-base font-semibold">Outstanding transactions</h2>
      <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full min-w-[760px] border-collapse text-sm" aria-label="Outstanding transactions">
          <thead>
            <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
              <th className="h-9 w-10 pl-3">
                <span className="sr-only">Apply</span>
              </th>
              <th className="px-2">Description</th>
              <th className="px-2">Due date</th>
              <th className="px-2 text-right">Original amount</th>
              <th className="px-2 text-right">Open balance</th>
              {homeCurrency ? (
                <th scope="col" className="px-2 text-right">
                  Open balance ({homeCurrency})
                </th>
              ) : null}
              <th className="w-40 px-2 text-right">Payment</th>
            </tr>
          </thead>
          <tbody>
            {state.kind === 'no-customer' ? (
              <tr>
                <td colSpan={cols} className="px-3 py-6 text-center text-muted">
                  Choose a customer to see their open invoices.
                </td>
              </tr>
            ) : state.kind === 'error' ? (
              <tr>
                <td colSpan={cols} className="p-3">
                  <LoadError error={state.error} onRetry={state.onRetry} />
                </td>
              </tr>
            ) : state.kind === 'loading' ? (
              <tr>
                <td colSpan={cols}>
                  <Loading label="Loading open invoices…" />
                </td>
              </tr>
            ) : invoices.length === 0 ? (
              <tr>
                <td colSpan={cols} className="px-3 py-6 text-center text-muted">
                  This customer has no open invoices. Anything you receive is kept as a credit.
                </td>
              </tr>
            ) : (
              invoices.map((inv) => (
                <tr key={inv.id} className="border-b border-border last:border-b-0">
                  <td className="pl-3">
                    <Checkbox
                      aria-label={`Apply to invoice ${inv.invoiceNo}`}
                      checked={(alloc[inv.id] ?? 0) > 0}
                      disabled={readOnly || inv.locked}
                      onCheckedChange={(v) => onToggle(inv, v === true)}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    Invoice # {inv.invoiceNo} ({formatDate(inv.invoiceDate)})
                  </td>
                  <td className="num px-2">{formatDate(inv.dueDate)}</td>
                  <td className="num px-2 text-right">{money(inv.total)}</td>
                  <td className="num px-2 text-right">{money(inv.balance)}</td>
                  {homeCurrency ? (
                    <td className="num px-2 text-right" data-testid="balance-home">
                      {inv.balanceHome === undefined ? '—' : moneyIn(inv.balanceHome, homeCurrency)}
                    </td>
                  ) : null}
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Payment for invoice ${inv.invoiceNo}`}
                      inputMode="decimal"
                      className="num h-8 text-right"
                      value={texts[inv.id] ?? ''}
                      readOnly={readOnly || inv.locked}
                      onChange={(e) => onTextsChange({ ...texts, [inv.id]: e.target.value })}
                      onBlur={() => {
                        const c = parseMoney(texts[inv.id] ?? '');
                        if (c !== null) onTextsChange({ ...texts, [inv.id]: money(c) });
                      }}
                    />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
