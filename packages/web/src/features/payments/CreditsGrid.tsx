import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { LoadError } from '@/components/ui/query-state';
import type { OpenCredit } from '@/data/sales-forms';
import { formatDate } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { creditKey } from './payment-allocation';

const money = (cents: number) => formatMoney(cents);

export const creditLabel = (c: OpenCredit) =>
  `${c.kind === 'credit-memo' ? 'Credit memo' : 'Payment'} # ${c.number} (${formatDate(c.date)})`;

/**
 * Receive payment grid 2, "Credits" (P4d, design "Receive payment"): the customer's open credit memos and unapplied
 * payments under the outstanding invoices. Shown only when the customer has some. `texts` holds the typed Amount
 * used per `creditKey`; ticking a row uses its open balance (the page decides how much fits).
 */
export function CreditsGrid({
  credits,
  texts,
  onTextsChange,
  onToggle,
  onAmountCommit,
  error,
  onRetry,
}: {
  credits: OpenCredit[];
  texts: Record<string, string>;
  onTextsChange: (texts: Record<string, string>) => void;
  onToggle: (credit: OpenCredit, checked: boolean) => void;
  /** After an Amount used is edited (blur): the page re-balances Amount received. */
  onAmountCommit: (texts: Record<string, string>) => void;
  error?: unknown;
  onRetry?: () => void;
}) {
  if (error) return <LoadError className="mt-4" error={error} onRetry={onRetry} />;
  if (credits.length === 0) return null;
  return (
    <>
      <h2 className="mt-6 text-base font-semibold">Credits</h2>
      <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full min-w-[760px] border-collapse text-sm" aria-label="Credits">
          <thead>
            <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
              <th className="h-9 w-10 pl-3">
                <span className="sr-only">Use</span>
              </th>
              <th className="px-2">Description</th>
              <th className="px-2 text-right">Original amount</th>
              <th className="px-2 text-right">Open balance</th>
              <th className="w-40 px-2 text-right">Amount used</th>
            </tr>
          </thead>
          <tbody>
            {credits.map((c) => {
              const key = creditKey(c);
              const label = creditLabel(c);
              return (
                <tr key={key} className="border-b border-border last:border-b-0">
                  <td className="pl-3">
                    <Checkbox
                      aria-label={`Use ${label}`}
                      checked={(parseMoney(texts[key] ?? '') ?? 0) > 0}
                      onCheckedChange={(v) => onToggle(c, v === true)}
                    />
                  </td>
                  <td className="px-2 py-1.5">{label}</td>
                  <td className="num px-2 text-right">{money(c.total)}</td>
                  <td className="num px-2 text-right">{money(c.remaining)}</td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Amount used from ${label}`}
                      inputMode="decimal"
                      className="num h-8 text-right"
                      value={texts[key] ?? ''}
                      onChange={(e) => onTextsChange({ ...texts, [key]: e.target.value })}
                      onBlur={() => {
                        const v = parseMoney(texts[key] ?? '');
                        const next = v !== null ? { ...texts, [key]: v ? money(v) : '' } : texts;
                        onAmountCommit(next);
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
