/** Customer detail additions for B2/B3: Statements and Delayed charges/credits tabs. */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { sds } from '@/data/sales-docs';
import { sq } from '@/data/sales-docs-queries';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { STATEMENT_TYPES } from '@/features/statements/statement-form';
import { signedTotal, typeLabel } from '@/features/delayed/delayed-lines';
import { useWriteLock } from '@/lib/write-lock';

const th = 'py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-subtle';

export function CustomerStatementsTab({ customerId }: { customerId: string }) {
  const list = useQuery(sq.customerStatements(customerId));
  const [error, setError] = useState<string | null>(null);
  if (list.isError) return <LoadError error={list.error} onRetry={() => void list.refetch()} />;
  if (list.isPending) return <Loading label="Loading statements…" />;
  const open = async (id: string) => {
    setError(null);
    try {
      window.open(URL.createObjectURL(await sds().savedStatementPdf(id)), '_blank', 'noopener');
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <div>
      <div className="mb-2 flex justify-end">
        <Link
          to="/statements/new"
          search={{ customerId }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Create statement
        </Link>
      </div>
      <FormAlert>{error}</FormAlert>
      {list.data.length === 0 ? (
        <p className="rounded-md border border-border bg-surface px-6 py-8 text-center text-sm text-muted">
          No statements saved for this customer yet.
        </p>
      ) : (
        <table className="w-full text-sm" aria-label="Statements">
          <thead>
            <tr className="border-b border-border">
              <th className={th}>Statement date</th>
              <th className={th}>Type</th>
              <th className={th}>Period</th>
              <th className={`${th} text-right`}>Balance</th>
              <th className={`${th} text-right`}>Action</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((s) => (
              <tr key={s.id} className="border-b border-border">
                <td className="num py-1.5">{formatDate(s.statementDate)}</td>
                <td className="py-1.5">{STATEMENT_TYPES.find((t) => t.value === s.statementType)?.label}</td>
                <td className="num py-1.5">
                  {s.startDate && s.endDate ? `${formatDate(s.startDate)} – ${formatDate(s.endDate)}` : '—'}
                </td>
                <td className="num py-1.5 text-right">{formatMoney(s.endingBalance, { symbol: true })}</td>
                <td className="py-1.5 text-right">
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => void open(s.id)}
                  >
                    View PDF
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CustomerDelayedTab({ customerId }: { customerId: string }) {
  const locked = useWriteLock();
  const list = useQuery(sq.customerDelayed(customerId));
  if (list.isError) return <LoadError error={list.error} onRetry={() => void list.refetch()} />;
  if (list.isPending) return <Loading label="Loading…" />;
  return (
    <div>
      <div className="mb-2 flex justify-end gap-4">
        <Link
          hidden={locked}
          to="/delayed-charges/new"
          search={{ customerId }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Create delayed charge
        </Link>
        <Link
          hidden={locked}
          to="/delayed-credits/new"
          search={{ customerId }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Create delayed credit
        </Link>
      </div>
      {list.data.length === 0 ? (
        <p className="rounded-md border border-border bg-surface px-6 py-8 text-center text-sm text-muted">
          No delayed charges or credits for this customer.
        </p>
      ) : (
        <table className="w-full text-sm" aria-label="Delayed charges and credits">
          <thead>
            <tr className="border-b border-border">
              <th className={th}>Date</th>
              <th className={th}>Type</th>
              <th className={th}>No.</th>
              <th className={th}>Status</th>
              <th className={`${th} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((t) => (
              <tr key={t.id} className="border-b border-border">
                <td className="num py-1.5">{formatDate(t.date)}</td>
                <td className="py-1.5">
                  <Link to="/delayed/$id" params={{ id: t.id }} className="text-primary hover:underline">
                    {typeLabel(t.type)}
                  </Link>
                </td>
                <td className="num py-1.5">{t.number}</td>
                <td className="py-1.5">
                  {t.status === 'open' ? (
                    <Badge tone="info">Open</Badge>
                  ) : t.invoiceId ? (
                    <Link
                      to="/invoices/$id"
                      params={{ id: t.invoiceId }}
                      className="text-primary hover:underline"
                    >
                      On an invoice
                    </Link>
                  ) : (
                    <Badge tone="neutral">Closed</Badge>
                  )}
                </td>
                <td className="num py-1.5 text-right">{formatMoney(signedTotal(t), { symbol: true })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
