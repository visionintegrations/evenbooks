/**
 * The customer's view of an estimate shared by link (`/estimate/$token`). No sign-in: it calls the public engine
 * endpoints with `publicRequest()` (no auth header, a 401 never signs anyone out).
 */
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { publicRequest } from '@/data/engine/http';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { toCents } from '@/lib/api/normalize';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

interface PublicEstimate {
  companyName: string | null;
  customerName: string | null;
  estimateNumber: string;
  estimateDate: string;
  expirationDate: string;
  message: string | null;
  currencyCode: string;
  subtotal: number;
  discountAmount: number | null;
  adjustment: number | null;
  total: number;
  status: string;
  acceptedBy: string | null;
  canRespond: boolean;
  lines: {
    index: number;
    itemName: string | null;
    description: string | null;
    quantity: number;
    rate: number;
    amount: number;
  }[];
}

const base = (token: string) => `/api/ob/public/estimates/${encodeURIComponent(token)}`;

/** What to tell the customer for a failed load or response. */
export function publicErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'This link is not valid. It may have been replaced or turned off.';
    if (err.status === 410) return 'This link has expired. Ask the sender for a new one.';
    if (err.status === 429) return 'Too many attempts. Wait a minute and try again.';
  }
  return errorMessage(err);
}

export function PublicEstimatePage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const queryClient = useQueryClient();
  const estimate = useQuery({
    queryKey: ['public-estimate', token],
    queryFn: () => publicRequest<PublicEstimate>('GET', base(token)),
    retry: false,
  });
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const respond = async (action: 'accept' | 'decline') => {
    if (!name.trim()) {
      setError('Type your name to respond.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await publicRequest('POST', `${base(token)}/${action}`, {
        name: name.trim(),
        ...(action === 'decline' && reason.trim() ? { reason: reason.trim() } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ['public-estimate', token] });
    } catch (err) {
      setError(
        err instanceof ApiError && err.codes.includes('ESTIMATE_ALREADY_RESPONDED')
          ? 'A response to this estimate was already recorded.'
          : publicErrorText(err),
      );
    } finally {
      setBusy(false);
    }
  };

  const money = (v: number | null | undefined) => formatMoney(toCents(v ?? 0), { symbol: true });

  return (
    <main className="min-h-screen bg-bg px-4 py-10 text-fg">
      <div className="mx-auto max-w-3xl rounded-lg border border-border bg-surface p-6 shadow-sm">
        {estimate.isPending ? (
          <Loading label="Loading estimate…" />
        ) : estimate.isError ? (
          <div role="alert">
            <h1 className="text-xl font-semibold">Estimate unavailable</h1>
            <p className="mt-2 text-sm text-muted">{publicErrorText(estimate.error)}</p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-sm text-muted">{estimate.data.companyName}</p>
                <h1 className="text-2xl font-semibold">Estimate {estimate.data.estimateNumber}</h1>
                <p className="mt-1 text-sm text-muted">
                  For {estimate.data.customerName} · Dated{' '}
                  {formatDate(estimate.data.estimateDate.slice(0, 10))} · Valid until{' '}
                  {formatDate(estimate.data.expirationDate.slice(0, 10))}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Total</p>
                <p className="num text-3xl font-semibold">{money(estimate.data.total)}</p>
              </div>
            </div>
            <table className="mt-6 w-full text-sm" aria-label="Estimate lines">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                  <th className="py-1.5">Product or service</th>
                  <th className="py-1.5 text-right">Qty</th>
                  <th className="py-1.5 text-right">Rate</th>
                  <th className="py-1.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {estimate.data.lines.map((l) => (
                  <tr key={l.index} className="border-b border-border">
                    <td className="py-1.5">
                      <div className="font-medium">{l.itemName}</div>
                      {l.description ? <div className="text-muted">{l.description}</div> : null}
                    </td>
                    <td className="num py-1.5 text-right">{l.quantity}</td>
                    <td className="num py-1.5 text-right">{money(l.rate)}</td>
                    <td className="num py-1.5 text-right">{money(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {estimate.data.message ? (
              <p className="mt-4 whitespace-pre-line text-sm">{estimate.data.message}</p>
            ) : null}

            <div className="mt-8 border-t border-border pt-5">
              {estimate.data.canRespond ? (
                <div className="space-y-3">
                  <div className="max-w-sm">
                    <Label htmlFor="respond-name">Your name</Label>
                    <Input id="respond-name" value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  {declining ? (
                    <div className="max-w-lg">
                      <Label htmlFor="respond-reason">Reason (optional)</Label>
                      <Textarea
                        id="respond-reason"
                        rows={2}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </div>
                  ) : null}
                  <FormAlert>{error}</FormAlert>
                  <div className="flex gap-2">
                    {declining ? (
                      <>
                        <Button variant="danger" disabled={busy} onClick={() => void respond('decline')}>
                          Decline estimate
                        </Button>
                        <Button onClick={() => setDeclining(false)}>Back</Button>
                      </>
                    ) : (
                      <>
                        <Button variant="primary" disabled={busy} onClick={() => void respond('accept')}>
                          Accept estimate
                        </Button>
                        <Button onClick={() => setDeclining(true)}>Decline</Button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-sm" role="status">
                  {estimate.data.status === 'accepted' ? (
                    <>
                      <Badge tone="positive">Accepted</Badge> Accepted
                      {estimate.data.acceptedBy ? ` by ${estimate.data.acceptedBy}` : ''}. Thank you.
                    </>
                  ) : estimate.data.status === 'rejected' ? (
                    <>
                      <Badge tone="danger">Declined</Badge> This estimate was declined.
                    </>
                  ) : (
                    'This estimate can no longer be answered online.'
                  )}
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
