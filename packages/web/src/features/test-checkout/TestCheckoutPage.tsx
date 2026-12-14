/**
 * The test payment provider's checkout (`/pay/test/$providerRef`). Development and demo installs only: the server
 * answers 404 unless the test provider is on. Approve / Decline make the server sign a provider event and deliver
 * it to its own webhook, so the real verify -> post path runs. No sign-in and no app shell.
 */
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { publicRequest } from '@/data/engine/http';
import { errorMessage } from '@/lib/api/errors';
import { toCents } from '@/lib/api/normalize';
import { formatMoney } from '@/lib/money';
import { publicErrorText } from '@/features/public-estimate/PublicEstimatePage';

interface TestCheckout {
  providerRef: string;
  status: string;
  amount: number;
  currencyCode: string;
  method: string | null;
  invoiceNo: string | null;
  organizationName: string | null;
}

interface TestCheckoutResult {
  status: string;
  amount: number;
  result: string;
  paymentReceivedId: number | null;
}

const base = (ref: string) => `/api/ob/payments/test-checkout/${encodeURIComponent(ref)}`;

/** A positive amount with at most two decimals. */
export function validPartialAmount(value: string): boolean {
  return /^\d{1,10}(\.\d{1,2})?$/.test(value.trim()) && Number(value) > 0;
}

export function TestCheckoutPage() {
  const { providerRef } = useParams({ strict: false }) as { providerRef: string };
  const queryClient = useQueryClient();
  const checkout = useQuery({
    queryKey: ['test-checkout', providerRef],
    queryFn: () => publicRequest<TestCheckout>('GET', base(providerRef)),
    retry: false,
  });
  const [partial, setPartial] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestCheckoutResult | null>(null);

  const respond = async (action: 'approve' | 'decline', amount?: string) => {
    if (amount !== undefined && !validPartialAmount(amount)) {
      setError('Enter an amount greater than zero, with at most two decimals.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await publicRequest<TestCheckoutResult>(
        'POST',
        `${base(providerRef)}/${action}`,
        amount !== undefined ? { amount: amount.trim() } : {},
      );
      setResult(res);
      await queryClient.invalidateQueries({ queryKey: ['test-checkout', providerRef] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const money = (v: number, currency: string) => formatMoney(toCents(v), { symbol: true, currency });

  return (
    <main className="min-h-screen bg-bg px-4 py-10 text-fg">
      <div className="mx-auto max-w-lg rounded-lg border border-border bg-surface p-6 shadow-sm">
        <Badge>Test payment, no money moves</Badge>
        {checkout.isPending ? (
          <Loading label="Loading checkout…" />
        ) : checkout.isError ? (
          <div role="alert" className="mt-4">
            <h1 className="text-xl font-semibold">Checkout unavailable</h1>
            <p className="mt-2 text-sm text-muted">{publicErrorText(checkout.error)}</p>
          </div>
        ) : (
          <>
            <p className="mt-4 text-sm text-muted">{checkout.data.organizationName}</p>
            <h1 className="text-2xl font-semibold">Pay invoice {checkout.data.invoiceNo ?? ''}</h1>
            <p className="num mt-2 text-3xl font-semibold">
              {money(checkout.data.amount, checkout.data.currencyCode)}
            </p>
            <p className="mt-1 text-sm text-muted">
              Method: {checkout.data.method === 'bank' ? 'Bank transfer' : 'Card'}
            </p>
            {result ? (
              <div role="status" className="mt-6 rounded-md border border-border p-3 text-sm">
                {result.status === 'succeeded'
                  ? `Payment of ${money(result.amount, checkout.data.currencyCode)} approved.`
                  : result.status === 'failed'
                    ? 'Payment declined. Nothing was recorded.'
                    : `Checkout is ${result.status}.`}
                {result.result === 'flagged' ? ' It was recorded and flagged for review.' : ''}
              </div>
            ) : checkout.data.status === 'pending' ? (
              <div className="mt-6 space-y-3">
                <FormAlert>{error}</FormAlert>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" disabled={busy} onClick={() => void respond('approve')}>
                    Approve
                  </Button>
                  <Button variant="danger" disabled={busy} onClick={() => void respond('decline')}>
                    Decline
                  </Button>
                </div>
                <div className="flex items-end gap-2">
                  <div className="max-w-[10rem]">
                    <Label htmlFor="partial-amount">Different amount</Label>
                    <Input
                      id="partial-amount"
                      inputMode="decimal"
                      value={partial}
                      onChange={(e) => setPartial(e.target.value)}
                    />
                  </div>
                  <Button disabled={busy} onClick={() => void respond('approve', partial)}>
                    Approve this amount
                  </Button>
                </div>
              </div>
            ) : (
              <p role="status" className="mt-6 text-sm text-muted">
                This checkout is {checkout.data.status}.
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}
