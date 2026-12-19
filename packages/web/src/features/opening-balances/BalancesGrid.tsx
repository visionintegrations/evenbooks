import { useMemo } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import type { Account } from '@/data/types';
import {
  blankRows,
  deleteRow,
  formatRowAmount,
  setRowAmount,
  type JournalRow,
} from '@/features/journal/journal-lines';
import { accountTree, accountTypeLabel } from '@/lib/accounts';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';
import {
  balanceSheetAccounts,
  isReceivableOrPayable,
  openingTotals,
  setOpeningAccount,
  type OpeningProblem,
} from './opening-balances-logic';

const th = 'h-9 px-2 text-left text-xs font-semibold uppercase tracking-wide text-muted';
const money = (c: number) => formatMoney(c, { symbol: true });

/** Step 2: the opening balances in journal-entry column order (Account, Debits, Credits, Description). */
export function BalancesGrid({
  rows,
  onRows,
  accounts,
  obeId,
  problems,
  highlightRow,
}: {
  rows: JournalRow[];
  onRows: (fn: (rows: JournalRow[]) => JournalRow[]) => void;
  accounts: Account[];
  obeId: string | undefined;
  problems: OpeningProblem[];
  highlightRow: number | null;
}) {
  const used = useMemo(() => new Set(rows.map((r) => r.accountId)), [rows]);
  const options = useMemo<ComboOption[]>(
    () =>
      accountTree(
        balanceSheetAccounts(accounts).filter((a) => a.active || used.has(a.id)),
        accounts,
      ).map((a) => ({ value: a.id, label: a.fullName, sub: accountTypeLabel(a.accountType) })),
    [accounts, used],
  );
  const typeOf = useMemo(() => new Map(accounts.map((a) => [a.id, a.accountType])), [accounts]);
  const rowProblem = useMemo(() => {
    const m = new Map<number, string>();
    for (const p of problems) if (p.row !== null && !m.has(p.row)) m.set(p.row, p.message);
    return m;
  }, [problems]);
  const t = openingTotals(rows, obeId, (id) => typeOf.get(id));

  return (
    <div>
      <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full min-w-[820px] border-collapse text-sm" aria-label="Opening balances">
          <thead>
            <tr className="border-b border-border bg-surface-2">
              <th className={`${th} w-10 text-center`}>#</th>
              <th className={`${th} w-72`}>Account</th>
              <th className={`${th} w-36 text-right`}>Debits</th>
              <th className={`${th} w-36 text-right`}>Credits</th>
              <th className={th}>Description</th>
              <th className="w-10">
                <span className="sr-only">Delete</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const problem = rowProblem.get(i);
              const arAp = isReceivableOrPayable(typeOf.get(r.accountId));
              return (
                <tr
                  key={r.key}
                  data-testid={`ob-row-${i}`}
                  aria-invalid={problem ? true : undefined}
                  className={cn(
                    'border-b border-border align-top',
                    highlightRow === i && 'bg-warning-soft',
                    problem && 'bg-danger-soft/50',
                  )}
                >
                  <td className="num pt-3 text-center text-muted">{i + 1}</td>
                  <td className="px-2 py-1">
                    <Combobox
                      ariaLabel={`Account, line ${i + 1}`}
                      options={options}
                      value={r.accountId}
                      invalid={Boolean(problem)}
                      onChange={(accountId) => onRows((rs) => setOpeningAccount(rs, i, accountId))}
                    />
                    {arAp ? (
                      <p className="mt-1 text-xs text-muted">
                        Checked against your imported open{' '}
                        {typeOf.get(r.accountId) === 'accounts-receivable' ? 'invoices' : 'bills'}, not
                        posted.
                      </p>
                    ) : null}
                    {problem ? <p className="mt-1 text-xs text-danger">{problem}</p> : null}
                  </td>
                  {(['debit', 'credit'] as const).map((side) => (
                    <td key={side} className="px-2 py-1">
                      <Input
                        aria-label={`${side === 'debit' ? 'Debits' : 'Credits'}, line ${i + 1}`}
                        inputMode="decimal"
                        className="num text-right"
                        value={r[side]}
                        onChange={(e) => {
                          const text = e.target.value;
                          onRows((rs) => setRowAmount(rs, i, side, text));
                        }}
                        onBlur={() => onRows((rs) => formatRowAmount(rs, i, side))}
                      />
                    </td>
                  ))}
                  <td className="px-2 pt-3 text-muted">{r.accountId ? 'Opening balance' : ''}</td>
                  <td className="pt-2 text-center">
                    <button
                      type="button"
                      aria-label={`Delete line ${i + 1}`}
                      className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                      onClick={() => onRows((rs) => deleteRow(rs, i))}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="bg-surface-2 font-semibold">
              <td />
              <td className="px-2 py-2 text-right">Total</td>
              <td className="num px-4 py-2 text-right" data-testid="ob-total-debits">
                {money(t.debit)}
              </td>
              <td className="num px-4 py-2 text-right" data-testid="ob-total-credits">
                {money(t.credit)}
              </td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => onRows((rs) => [...rs, ...blankRows()])}>Add lines</Button>
        <Button onClick={() => onRows(() => blankRows())}>Clear all lines</Button>
      </div>
      <p className="mt-3 text-sm" aria-live="polite" data-testid="ob-difference">
        {t.tbMode ? (
          t.outOfBalance ? (
            <span className="text-danger">Out of balance by {money(Math.abs(t.outOfBalance))}</span>
          ) : (
            <span className="text-positive">Debits and credits are equal.</span>
          )
        ) : t.obe > 0 ? (
          <>Opening Balance Equity will be credited {money(t.obe)}.</>
        ) : t.obe < 0 ? (
          <>Opening Balance Equity will be debited {money(-t.obe)}.</>
        ) : (
          <>Nothing goes to Opening Balance Equity.</>
        )}
      </p>
    </div>
  );
}
