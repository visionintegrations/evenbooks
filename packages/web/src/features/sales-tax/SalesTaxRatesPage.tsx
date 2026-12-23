import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { SalesTaxRate } from '@/data/types';
import { useWriteLock } from '@/lib/write-lock';
import { CombinedRateDialog, useInvalidateSalesTax } from './SalesTaxDialogs';
import { SalesTaxHeader } from './SalesTaxHeader';
import { useSalesTaxAbilities } from './use-sales-tax-abilities';
import { salesTaxErrorMessage } from './sales-tax-logic';

const pct = (n: number) => `${Number(n.toFixed(4))}%`;

/** Single rates (each owed to one agency) and combined rates (several single rates charged as one). */
export function SalesTaxRatesPage() {
  const locked = useWriteLock();
  const rates = useQuery(q.salesTaxRates());
  const agencies = useQuery(q.taxAgencies());
  const can = useSalesTaxAbilities();
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const [editing, setEditing] = useState<SalesTaxRate | null | 'new'>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const all = rates.data ?? [];
  const singles = all.filter((r) => !r.isCombined);
  const combined = all.filter((r) => r.isCombined);

  const assign = async (rate: SalesTaxRate, agencyId: string) => {
    setError(null);
    setBusy(rate.id);
    try {
      await ds().assignRateAgency(rate.id, agencyId || null);
      await invalidate();
      toast(agencyId ? `${rate.name} now goes to the chosen agency.` : `${rate.name} has no agency now.`);
    } catch (err) {
      setError(`${rate.name}: ${salesTaxErrorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <SalesTaxHeader
        actions={
          can.create ? (
            <Button variant="primary" disabled={singles.length < 2} onClick={() => setEditing('new')}>
              New combined rate
            </Button>
          ) : null
        }
      />
      {rates.isError ? (
        <LoadError className="mt-6" error={rates.error} onRetry={() => void rates.refetch()} />
      ) : rates.isPending ? (
        <Loading label="Loading rates…" />
      ) : (
        <>
          <h2 className="mt-5 text-base font-semibold">Single rates</h2>
          <p className="text-sm text-muted">
            Each rate is owed to one agency. New rates are added in the company’s tax rate settings.
          </p>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-danger">
              {error}
            </p>
          ) : null}
          {singles.length === 0 ? (
            <p className="mt-2 rounded-md border border-border px-4 py-6 text-center text-sm text-muted">
              No tax rates yet.
            </p>
          ) : (
            <table className="mt-2 w-full border-collapse text-sm" aria-label="Single rates">
              <thead>
                <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="py-2">Name</th>
                  <th className="px-2">Code</th>
                  <th className="px-2 text-right">Rate</th>
                  <th className="w-72 px-2">Agency</th>
                </tr>
              </thead>
              <tbody>
                {singles.map((r) => (
                  <tr key={r.id} className="border-b border-border">
                    <td className="py-1.5">
                      {r.name} {r.active ? null : <Badge>Inactive</Badge>}
                    </td>
                    <td className="px-2">{r.code}</td>
                    <td className="num px-2 text-right">{pct(r.rate)}</td>
                    <td className="px-2 py-1">
                      {can.edit ? (
                        <Select
                          aria-label={`Agency for ${r.name}`}
                          value={r.agencyId ?? ''}
                          disabled={busy === r.id}
                          onChange={(e) => void assign(r, e.target.value)}
                        >
                          <option value="">No agency</option>
                          {(agencies.data ?? []).map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        (r.agencyName ?? <span className="text-muted">No agency</span>)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2 className="mt-8 text-base font-semibold">Combined rates</h2>
          <p className="text-sm text-muted">
            Charged as one rate on sales; the tax is split between the agencies of the rates inside it.
          </p>
          {combined.length === 0 ? (
            <p className="mt-2 rounded-md border border-border px-4 py-6 text-center text-sm text-muted">
              No combined rates yet.
            </p>
          ) : (
            <table className="mt-2 w-full border-collapse text-sm" aria-label="Combined rates">
              <thead>
                <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="py-2">Name</th>
                  <th className="px-2">Code</th>
                  <th className="px-2">Made up of</th>
                  <th className="px-2 text-right">Rate</th>
                  <th className="w-20 px-2" />
                </tr>
              </thead>
              <tbody>
                {combined.map((r) => (
                  <tr key={r.id} className="border-b border-border">
                    <td className="py-1.5">{r.name}</td>
                    <td className="px-2">{r.code}</td>
                    <td className="px-2 text-muted">
                      {r.components
                        .map((c) => `${c.name} ${pct(c.rate)} (${c.agencyName ?? 'no agency'})`)
                        .join(' + ')}
                    </td>
                    <td className="num px-2 text-right">{pct(r.rate)}</td>
                    <td className="px-2 text-right">
                      {can.edit ? (
                        <button
                          hidden={locked}
                          type="button"
                          className="text-sm font-medium text-primary hover:underline"
                          onClick={() => setEditing(r)}
                          aria-label={`Edit ${r.name}`}
                        >
                          Edit
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing !== null ? (
          <CombinedRateDialog
            rate={editing === 'new' ? null : editing}
            rates={all}
            onDone={() => setEditing(null)}
          />
        ) : null}
      </Dialog>
    </div>
  );
}
