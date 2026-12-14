/**
 * The customer's view of one invoice: summary card, lines, totals, Download PDF and Pay. Used by the shared
 * invoice link (`/invoice/$token`) and inside the customer portal (`/portal/$token/invoices/$invoiceId`); the
 * caller passes the endpoint URLs. After paying, the provider sends the customer back with `?payment=<ref>`, and
 * the page shows the result (polling while it is still pending).
 */
import { useEffect, useRef, useState } from 'react';
import { useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { publicRequest } from '@/data/engine/http';
import { toCents } from '@/lib/api/normalize';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import {
  formatOrgAddress,
  METHOD_LABELS,
  paymentRefFrom,
  publicMoney,
  STATUS_LABELS,
  validatePayAmount,
  type PayMethod,
  type PaymentStatus,
  type PublicInvoice,
} from './portal-model';
import { publicErrorText } from './public-errors';
import { LinkProblem, OrgHeader } from './public-layout';

export interface InvoiceEndpoints {
  view: string;
  pdf: string;
  pay: string;
}

const POLL_MS = 2000;
const POLL_LIMIT_MS = 30_000;

export function PublicInvoiceView({
  endpoints,
  queryKey,
  showOrgHeader = true,
}: {
  endpoints: InvoiceEndpoints;
  queryKey: readonly unknown[];
  showOrgHeader?: boolean;
}) {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const paymentRef = paymentRefFrom(search);
  const invoice = useQuery({
    queryKey,
    queryFn: () => publicRequest<PublicInvoice>('GET', endpoints.view),
    retry: false,
  });

  if (invoice.isPending) return <Loading label="Loading invoice…" />;
  if (invoice.isError) return <LinkProblem error={invoice.error} what="Invoice" />;
  const { organization, invoice: inv, payment } = invoice.data;
  const money = (v: number | null | undefined) => publicMoney(v, inv.currencyCode);
  const status = STATUS_LABELS[inv.status] ?? { label: inv.status, tone: 'neutral' as const };

  return (
    <div>
      {showOrgHeader ? (
        <OrgHeader
          name={organization.name ?? ''}
          address={formatOrgAddress(organization.address)}
          logoUri={organization.logoUri}
        />
      ) : null}
      {paymentRef ? <PaymentResult publicRef={paymentRef} invoiceQueryKey={queryKey} /> : null}

      <section
        aria-label="Invoice summary"
        className="mt-5 flex flex-wrap items-start justify-between gap-4 rounded-md border border-border bg-surface-2 p-4"
      >
        <div>
          <h1 className="text-2xl font-semibold">Invoice {inv.invoiceNo}</h1>
          <p className="mt-1 text-sm text-muted">
            {inv.customerName ? `For ${inv.customerName} · ` : ''}Dated{' '}
            {formatDate(inv.invoiceDate.slice(0, 10))}
          </p>
          <p className="mt-1 text-sm">
            Due {formatDate(inv.dueDate.slice(0, 10))} <Badge tone={status.tone}>{status.label}</Badge>
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Balance due</p>
          <p className="num text-3xl font-semibold">{money(inv.balanceDue)}</p>
          <a
            href={endpoints.pdf}
            className="mt-2 inline-block text-sm font-medium text-primary hover:underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            Download PDF
          </a>
        </div>
      </section>

      <table className="mt-6 w-full text-sm" aria-label="Invoice lines">
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
            <th className="py-1.5">Product or service</th>
            <th className="py-1.5 text-right">Qty</th>
            <th className="py-1.5 text-right">Rate</th>
            <th className="py-1.5 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l, i) => (
            <tr key={i} className="border-b border-border">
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

      <dl className="ml-auto mt-4 w-full max-w-xs space-y-1 text-sm" aria-label="Totals">
        <TotalRow label="Subtotal" value={money(inv.subtotal)} />
        {toCents(inv.discount) ? <TotalRow label="Discount" value={`-${money(inv.discount)}`} /> : null}
        {toCents(inv.tax) ? <TotalRow label="Tax" value={money(inv.tax)} /> : null}
        <TotalRow label="Total" value={money(inv.total)} strong />
        {toCents(inv.amountPaid) ? <TotalRow label="Amount paid" value={money(inv.amountPaid)} /> : null}
        <TotalRow label="Balance due" value={money(inv.balanceDue)} strong />
      </dl>
      {inv.customerMessage ? <p className="mt-4 whitespace-pre-line text-sm">{inv.customerMessage}</p> : null}

      <div className="mt-8 border-t border-border pt-5">
        {payment.payable && payment.methods.length ? (
          <PayForm
            payUrl={endpoints.pay}
            balanceDue={inv.balanceDue}
            currency={inv.currencyCode}
            methods={payment.methods}
            allowPartial={payment.allowPartial}
          />
        ) : inv.status === 'paid' ? (
          <p role="status" className="text-sm">
            This invoice is paid. Thank you.
          </p>
        ) : (
          <p className="text-sm text-muted">
            Online payment isn’t available for this invoice. Contact {organization.name || 'the sender'} to
            arrange payment.
          </p>
        )}
      </div>
    </div>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? 'font-semibold' : ''}`}>
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}

function PayForm({
  payUrl,
  balanceDue,
  currency,
  methods,
  allowPartial,
}: {
  payUrl: string;
  balanceDue: number;
  currency: string;
  methods: PayMethod[];
  allowPartial: boolean;
}) {
  const [amount, setAmount] = useState(formatMoney(toCents(balanceDue)).replace(/,/g, ''));
  const [method, setMethod] = useState<PayMethod>(methods[0]!);
  const [payerName, setPayerName] = useState('');
  const [payerEmail, setPayerEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pay = async () => {
    const checked = validatePayAmount(allowPartial ? amount : String(balanceDue), balanceDue, allowPartial);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await publicRequest<{ redirectUrl: string; publicRef: string }>('POST', payUrl, {
        amount: checked.amount,
        method,
        ...(payerName.trim() ? { payerName: payerName.trim() } : {}),
        ...(payerEmail.trim() ? { payerEmail: payerEmail.trim() } : {}),
      });
      window.location.assign(res.redirectUrl);
    } catch (err) {
      setError(publicErrorText(err));
      setBusy(false);
    }
  };

  return (
    <section aria-label="Pay this invoice" className="space-y-3">
      <h2 className="text-lg font-semibold">Pay this invoice</h2>
      <div className="max-w-[12rem]">
        <Label htmlFor="pay-amount">Amount ({currency})</Label>
        <Input
          id="pay-amount"
          inputMode="decimal"
          value={amount}
          readOnly={!allowPartial}
          onChange={(e) => setAmount(e.target.value)}
        />
        {!allowPartial ? <p className="mt-1 text-xs text-muted">Pay the full balance.</p> : null}
      </div>
      <fieldset>
        <legend className="text-sm font-medium">Pay by</legend>
        <div className="mt-1 flex gap-4">
          {methods.map((m) => (
            <label key={m} className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name="pay-method"
                value={m}
                checked={method === m}
                onChange={() => setMethod(m)}
              />
              {METHOD_LABELS[m]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <div className="w-64">
          <Label htmlFor="payer-name">Your name (optional)</Label>
          <Input id="payer-name" value={payerName} onChange={(e) => setPayerName(e.target.value)} />
        </div>
        <div className="w-64">
          <Label htmlFor="payer-email">Email for a receipt (optional)</Label>
          <Input
            id="payer-email"
            type="email"
            value={payerEmail}
            onChange={(e) => setPayerEmail(e.target.value)}
          />
        </div>
      </div>
      <FormAlert>{error}</FormAlert>
      <Button variant="primary" disabled={busy} onClick={() => void pay()}>
        {busy ? 'Opening checkout…' : 'Pay now'}
      </Button>
    </section>
  );
}

/** The result banner after returning from checkout. Polls every 2 s for up to 30 s while pending. */
function PaymentResult({
  publicRef,
  invoiceQueryKey,
}: {
  publicRef: string;
  invoiceQueryKey: readonly unknown[];
}) {
  const queryClient = useQueryClient();
  const started = useRef(Date.now());
  const status = useQuery({
    queryKey: ['public-payment', publicRef],
    queryFn: () =>
      publicRequest<PaymentStatus>('GET', `/api/ob/public/payments/${encodeURIComponent(publicRef)}`),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.status === 'pending' && Date.now() - started.current < POLL_LIMIT_MS ? POLL_MS : false,
  });
  const final = status.data?.status;
  useEffect(() => {
    if (final === 'succeeded') void queryClient.invalidateQueries({ queryKey: invoiceQueryKey });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [final]);

  if (status.isPending) return null;
  if (status.isError) return null;
  const s = status.data;
  const tone =
    s.status === 'succeeded'
      ? 'border-positive bg-positive-soft'
      : s.status === 'failed'
        ? 'border-danger bg-danger-soft'
        : 'border-border bg-surface-2';
  return (
    <div role="status" className={`mt-4 rounded-md border p-3 text-sm ${tone}`}>
      {s.status === 'succeeded' ? (
        <>
          <strong>Payment received, thank you.</strong> {publicMoney(s.amount, s.currencyCode)} was paid.
        </>
      ) : s.status === 'failed' ? (
        <>
          <strong>The payment did not go through.</strong> Nothing was charged. You can try again below.
        </>
      ) : Date.now() - started.current < POLL_LIMIT_MS ? (
        'Checking your payment…'
      ) : (
        'Your payment is still being processed. Check back in a few minutes.'
      )}
    </div>
  );
}
