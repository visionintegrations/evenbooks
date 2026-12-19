/**
 * Delayed charge / delayed credit (B3, spec 3.7): Customer, date, No.; product/service grid; Memo; Total. They post
 * nothing until added to an invoice, and are read-only once on an invoice (closed).
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileText, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { sds, type DelayedTxn, type DelayedType } from '@/data/sales-docs';
import { SALES_DOC_KEYS, sq } from '@/data/sales-docs-queries';
import { errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { cellNumber } from '@/features/invoices/invoice-schema';
import { DateField } from '@/features/invoices/InvoiceFormPage';
import { delayedLineCents, typeLabel } from './delayed-lines';

interface Row {
  key: number;
  productId: string;
  description: string;
  qty: string;
  rate: string;
}

let seq = 0;
const blank = (): Row => ({ key: ++seq, productId: '', description: '', qty: '', rate: '' });

const rowCents = (r: Row) => {
  const qty = cellNumber(r.qty) ?? (r.rate ? 1 : 0);
  const rate = cellNumber(r.rate) ?? 0;
  return r.productId ? delayedLineCents(qty, rate) : 0;
};

export function DelayedChargePage() {
  return <DelayedNew type="charge" />;
}
export function DelayedCreditPage() {
  return <DelayedNew type="credit" />;
}

function DelayedNew({ type }: { type: DelayedType }) {
  const search = useSearch({ strict: false }) as { customerId?: string };
  return <DelayedForm key={`new-${type}`} type={type} initialCustomerId={search.customerId} />;
}

export function DelayedEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const txn = useQuery(sq.delayed(id));
  if (txn.isError)
    return <LoadError className="mt-10" error={txn.error} onRetry={() => void txn.refetch()} />;
  if (!txn.data) return <Loading label="Loading…" />;
  return <DelayedForm key={id} type={txn.data.type} saved={txn.data} />;
}

function DelayedForm({
  type,
  saved,
  initialCustomerId,
}: {
  type: DelayedType;
  saved?: DelayedTxn;
  initialCustomerId?: string;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data: customers = [] } = useQuery(q.customers());
  const { data: products = [] } = useQuery(q.products());
  const readOnly = saved?.status === 'closed';
  const init = () => ({
    customerId: saved?.customerId ?? initialCustomerId ?? '',
    date: saved?.date ?? todayIso(),
    number: saved?.number ?? '',
    memo: saved?.memo ?? '',
    rows: saved
      ? [
          ...saved.lines.map((l) => ({
            key: ++seq,
            productId: l.productId,
            description: l.description,
            qty: String(l.qty),
            rate: String(l.rate),
          })),
          blank(),
        ]
      : [blank(), blank()],
  });
  const [v, setV] = useState(init);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const total = v.rows.reduce((s, r) => s + rowCents(r), 0);
  const productOptions = useMemo(
    () => products.map((p) => ({ value: p.id, label: p.name, sub: p.sku })),
    [products],
  );
  const label = typeLabel(type);

  useEffect(() => {
    if (initialCustomerId && !v.customerId) setV((x) => ({ ...x, customerId: initialCustomerId }));
  }, [initialCustomerId, v.customerId]);

  const set = (patch: Partial<typeof v>) => {
    setV((x) => ({ ...x, ...patch }));
    setDirty(true);
  };
  const setRow = (i: number, patch: Partial<Row>) => {
    const rows = v.rows.map((r, n) => (n === i ? { ...r, ...patch } : r));
    if (i === rows.length - 1) rows.push(blank());
    if (patch.productId) {
      const p = products.find((x) => x.id === patch.productId);
      const r = rows[i]!;
      if (p && !r.rate) r.rate = String(p.rate / 100);
      if (p && !r.qty) r.qty = '1';
      if (p && !r.description) r.description = p.description;
    }
    set({ rows });
  };

  const close = () => {
    if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/customers' });
  };

  const save = async (action: 'close' | 'new') => {
    const lines = v.rows
      .filter((r) => r.productId)
      .map((r) => ({
        productId: r.productId,
        description: r.description,
        qty: cellNumber(r.qty) ?? 1,
        rate: cellNumber(r.rate) ?? 0,
      }));
    if (!v.customerId) return setError('Choose a customer.');
    if (!lines.length) return setError('Add at least one product or service line.');
    setBusy(true);
    setError(null);
    try {
      await sds().saveDelayed(saved?.id ?? null, {
        type,
        customerId: v.customerId,
        date: v.date,
        number: v.number,
        memo: v.memo,
        lines,
      });
      await Promise.all(SALES_DOC_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`${label} saved (${formatMoney(total, { symbol: true })}).`);
      setDirty(false);
      if (action === 'new') {
        if (saved) void navigate({ to: type === 'credit' ? '/delayed-credits/new' : '/delayed-charges/new' });
        else setV({ ...init(), customerId: '', rows: [blank(), blank()] });
      } else void navigate({ to: '/customers/$id', params: { id: v.customerId } });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!saved || !window.confirm(`Delete this ${label.toLowerCase()}?`)) return;
    try {
      await sds().deleteDelayed(saved.id);
      await Promise.all(SALES_DOC_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`${label} deleted.`);
      void navigate({ to: '/customers/$id', params: { id: saved.customerId } });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label={label}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <FileText className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">
          {label}{' '}
          <span className="num font-normal text-muted">
            {v.number ? `#${v.number}` : saved ? '' : '(new)'}
          </span>
        </h1>
        {readOnly ? <Badge tone="neutral">On an invoice</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1100px] px-6 py-5">
          {readOnly ? (
            <p className="mb-4 rounded-md border border-border bg-surface px-4 py-2 text-sm" role="status">
              This {label.toLowerCase()} is on an invoice, so it can’t be changed. Delete the invoice to
              reopen it.
            </p>
          ) : null}
          <fieldset disabled={readOnly} className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="flex flex-wrap gap-4">
                <div className="w-72">
                  <Label htmlFor="delayed-customer">Customer</Label>
                  <Combobox
                    id="delayed-customer"
                    ariaLabel="Customer"
                    placeholder="Choose a customer"
                    options={customers
                      .filter((c) => c.active)
                      .map((c) => ({ value: c.id, label: c.displayName }))}
                    value={v.customerId}
                    onChange={(id) => set({ customerId: id })}
                  />
                </div>
                <div className="w-44">
                  <Label htmlFor="delayed-date">Date</Label>
                  <DateField id="delayed-date" value={v.date} onChange={(d) => set({ date: d })} />
                </div>
                <div className="w-36">
                  <Label htmlFor="delayed-no">No.</Label>
                  <Input
                    id="delayed-no"
                    className="num"
                    placeholder="Automatic"
                    value={v.number}
                    onChange={(e) => set({ number: e.target.value })}
                  />
                </div>
              </div>
              <div className="text-right">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Total</p>
                <p className="num text-[30px] font-semibold" aria-live="polite">
                  {formatMoney(total, { symbol: true })}
                </p>
              </div>
            </div>
            <table className="w-full text-sm" aria-label="Lines">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                  <th className="w-8 py-1.5">#</th>
                  <th className="py-1.5">Product/service</th>
                  <th className="py-1.5">Description</th>
                  <th className="w-24 py-1.5 text-right">Qty</th>
                  <th className="w-28 py-1.5 text-right">Rate</th>
                  <th className="w-32 py-1.5 text-right">Amount</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r, i) => (
                  <tr key={r.key} className="border-b border-border">
                    <td className="num py-1 text-muted">{i + 1}</td>
                    <td className="py-1 pr-2">
                      <Combobox
                        ariaLabel={`Product or service, line ${i + 1}`}
                        options={productOptions}
                        value={r.productId}
                        onChange={(id) => setRow(i, { productId: id })}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={`Description, line ${i + 1}`}
                        value={r.description}
                        onChange={(e) => setRow(i, { description: e.target.value })}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={`Qty, line ${i + 1}`}
                        className="num text-right"
                        inputMode="decimal"
                        value={r.qty}
                        onChange={(e) => setRow(i, { qty: e.target.value })}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={`Rate, line ${i + 1}`}
                        className="num text-right"
                        inputMode="decimal"
                        value={r.rate}
                        onChange={(e) => setRow(i, { rate: e.target.value })}
                      />
                    </td>
                    <td className="num py-1 text-right">{r.productId ? formatMoney(rowCents(r)) : ''}</td>
                    <td className="py-1 text-right">
                      {v.rows.length > 1 ? (
                        <button
                          type="button"
                          aria-label={`Delete line ${i + 1}`}
                          className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                          onClick={() => set({ rows: v.rows.filter((_, n) => n !== i) })}
                        >
                          <Trash2 className="size-4" />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="max-w-lg">
              <Label htmlFor="delayed-memo">Memo</Label>
              <Textarea
                id="delayed-memo"
                rows={2}
                value={v.memo}
                onChange={(e) => set({ memo: e.target.value })}
              />
            </div>
          </fieldset>
          <div className="mt-4 max-w-lg">
            <FormAlert>{error}</FormAlert>
          </div>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        {saved && !readOnly ? (
          <Button variant="footer" onClick={() => void remove()}>
            Delete
          </Button>
        ) : null}
        <div className="mx-auto" />
        {readOnly ? null : (
          <div className="flex">
            <Button
              variant="footer-primary"
              className="rounded-r-none"
              disabled={busy}
              onClick={() => void save('new')}
            >
              Save and new
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="footer-primary"
                  className="rounded-l-none border-l border-white/30 px-2"
                  aria-label="More save options"
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top">
                <DropdownMenuItem onSelect={() => void save('close')}>Save and close</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </form>
  );
}
