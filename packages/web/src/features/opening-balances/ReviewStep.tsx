import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { blockingErrors, conflictTypeLabel, confirmableErrors } from './opening-balances-logic';
import type { OpeningPlanError, OpeningPreview } from './types';

const th = 'h-9 px-3 text-left text-xs font-semibold uppercase tracking-wide text-muted';
const money = (c: number) => formatMoney(c, { symbol: true });
const amount = (c: number) => (c ? money(c) : '');
/** Debit-positive balance in words. */
const signed = (c: number) => (c < 0 ? `${money(-c)} Cr` : c > 0 ? `${money(c)} Dr` : money(0));

function ErrorList({
  errors,
  rowOfLine,
  onFixRow,
}: {
  errors: OpeningPlanError[];
  rowOfLine: number[];
  onFixRow: (row: number | null) => void;
}) {
  return (
    <ul className="mt-2 space-y-1">
      {errors.map((e, i) => {
        const row = e.line !== null ? (rowOfLine[e.line] ?? null) : null;
        return (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <span>
              {row !== null ? `Line ${row + 1}: ` : ''}
              {e.message}
            </span>
            <Button size="sm" variant="link" onClick={() => onFixRow(row)}>
              {row !== null ? `Go to line ${row + 1}` : 'Back to balances'}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** Step 3: exactly what the engine will post (its dry-run answer, not the grid's arithmetic). */
export function ReviewStep({
  preview,
  rowOfLine,
  onFixRow,
}: {
  preview: OpeningPreview;
  /** Engine line index → grid row (0-based). */
  rowOfLine: number[];
  onFixRow: (row: number | null) => void;
}) {
  const p = preview;
  const blocking = blockingErrors(p);
  const confirmable = confirmableErrors(p);
  // The engine appends the Opening Balance Equity difference as the last line.
  const obeIndex = p.openingBalanceEquity !== 0 ? p.lines.length - 1 : -1;
  const conflictDetails = [
    ...(p.conflicts.earliestDate ? [`earliest ${formatDate(p.conflicts.earliestDate)}`] : []),
    ...(p.conflicts.types.length ? [p.conflicts.types.map(conflictTypeLabel).join(', ')] : []),
  ];
  return (
    <div className="space-y-5">
      {blocking.length ? (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger-soft p-4 text-sm">
          <p className="font-medium text-danger">Fix these before posting</p>
          <ErrorList errors={blocking} rowOfLine={rowOfLine} onFixRow={onFixRow} />
        </div>
      ) : null}

      {confirmable.length ? (
        <div
          role="status"
          className="rounded-md border border-warning/40 bg-warning-soft p-4 text-sm"
          data-testid="ob-confirmable"
        >
          <p className="font-medium">You can post with these differences after confirming</p>
          <ErrorList errors={confirmable} rowOfLine={rowOfLine} onFixRow={onFixRow} />
        </div>
      ) : null}

      {p.conflicts.count > 0 ? (
        <div
          role="status"
          className="flex gap-3 rounded-md border border-warning/40 bg-warning-soft p-4 text-sm"
          data-testid="ob-conflicts"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <p>
            {p.conflicts.count} transaction{p.conflicts.count === 1 ? ' is' : 's are'} already dated on or
            before {formatDate(p.conversionDate)}
            {conflictDetails.length ? ` (${conflictDetails.join('; ')})` : ''}. Posting asks you to confirm.
          </p>
        </div>
      ) : null}

      {p.warnings.length ? (
        <ul className="rounded-md border border-warning/40 bg-warning-soft p-4 text-sm">
          {p.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      ) : null}

      <section>
        <h2 className="text-base font-semibold">Journal entry to post</h2>
        <p className="text-sm text-muted">
          Journal no. OPENING-BALANCE, dated {formatDate(p.conversionDate)}.
        </p>
        <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
          <table className="w-full border-collapse text-sm" aria-label="Journal lines to post">
            <thead>
              <tr className="border-b border-border bg-surface-2">
                <th className={th}>Account</th>
                <th className={`${th} text-right`}>Debits</th>
                <th className={`${th} text-right`}>Credits</th>
                <th className={th}>Description</th>
              </tr>
            </thead>
            <tbody>
              {p.lines.map((l, i) => (
                <tr key={`${l.accountId}-${i}`} className="border-b border-border">
                  <td className="px-3 py-2">
                    {l.accountName} {i === obeIndex ? <Badge tone="info">Difference</Badge> : null}
                  </td>
                  <td className="num px-3 py-2 text-right">{amount(l.debit)}</td>
                  <td className="num px-3 py-2 text-right">{amount(l.credit)}</td>
                  <td className="px-3 py-2 text-muted">Opening balance</td>
                </tr>
              ))}
              {p.lines.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-center text-muted">
                    No lines to post
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr className="bg-surface-2 font-semibold">
                <td className="px-3 py-2 text-right">Total</td>
                <td className="num px-3 py-2 text-right" data-testid="ob-review-debits">
                  {money(p.totalDebit)}
                </td>
                <td className="num px-3 py-2 text-right" data-testid="ob-review-credits">
                  {money(p.totalCredit)}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <dl className="mt-3 grid max-w-md grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
          <dt>{p.tbMode ? 'Opening Balance Equity (from your trial balance)' : 'Opening Balance Equity'}</dt>
          <dd className="num text-right" data-testid="ob-review-obe">
            {p.openingBalanceEquity >= 0
              ? `${money(p.openingBalanceEquity)} credit`
              : `${money(-p.openingBalanceEquity)} debit`}
          </dd>
          <dt>Opening Balance Equity after posting</dt>
          <dd className="num text-right">{money(p.expectedObeBalance)}</dd>
        </dl>
      </section>

      {p.skipped.length ? (
        <section>
          <h2 className="text-base font-semibold">A/R and A/P: checked, not posted</h2>
          <p className="text-sm text-muted">
            These balances come from the open invoices and bills you imported. What you entered is only
            compared with them.
          </p>
          <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full border-collapse text-sm" aria-label="A/R and A/P check">
              <thead>
                <tr className="border-b border-border bg-surface-2">
                  <th className={th}>Account</th>
                  <th className={`${th} text-right`}>You entered</th>
                  <th className={`${th} text-right`}>Imported open items</th>
                  <th className={`${th} text-right`}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {p.skipped.map((s) => {
                  const diff = s.provided - s.imported;
                  return (
                    <tr key={s.accountId} className="border-b border-border">
                      <td className="px-3 py-2">{s.accountName}</td>
                      <td className="num px-3 py-2 text-right">{signed(s.provided)}</td>
                      <td className="num px-3 py-2 text-right">{signed(s.imported)}</td>
                      <td className={`num px-3 py-2 text-right ${diff ? 'text-danger' : ''}`}>
                        {diff ? signed(diff) : 'None'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
