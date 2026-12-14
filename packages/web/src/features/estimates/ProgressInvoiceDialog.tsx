import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { sds, type EstimateProgressLine } from '@/data/sales-docs';
import { SALES_DOC_KEYS, sq } from '@/data/sales-docs-queries';
import { errorMessage } from '@/lib/api/errors';
import { addDays, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney, type Cents } from '@/lib/money';
import {
  overRemaining,
  progressAmounts,
  progressBody,
  progressError,
  progressTotal,
  type ProgressMode,
} from './progress-invoice';

const MODES: { value: ProgressMode; label: string }[] = [
  { value: 'remaining', label: 'Remaining total' },
  { value: 'percentage', label: 'Same percentage on every line' },
  { value: 'lines', label: 'Enter an amount per line' },
];

/** "Create invoice" from an estimate: invoice the rest, a percentage of every line, or typed amounts per line. */
export function ProgressInvoiceDialog({
  estimateId,
  estimateNo,
  onClose,
}: {
  estimateId: string;
  estimateNo: string;
  onClose: () => void;
}) {
  const progress = useQuery(sq.estimateProgress(estimateId));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Create invoice from estimate ${estimateNo}`}
        description="Choose how much of the estimate this invoice covers."
        className="w-[min(860px,94vw)]"
      >
        {progress.isError ? (
          <LoadError error={progress.error} onRetry={() => void progress.refetch()} />
        ) : progress.isPending ? (
          <Loading label="Loading estimate…" />
        ) : (
          <ProgressForm
            estimateId={estimateId}
            lines={progress.data.lines}
            untouched={progress.data.invoicedAmount === 0}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ProgressForm({
  estimateId,
  lines,
  untouched,
  onClose,
}: {
  estimateId: string;
  lines: EstimateProgressLine[];
  untouched: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<ProgressMode>('remaining');
  const [pctText, setPctText] = useState('');
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [invoiceDate, setInvoiceDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState(addDays(todayIso(), 30));
  const [invoiceNo, setInvoiceNo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const percentage = pctText.trim() === '' ? undefined : Number(pctText);
  const customCents = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(custom).map(([k, v]) => [Number(k), v.trim() ? parseMoney(v) : null]),
      ) as Record<number, Cents | null>,
    [custom],
  );
  const amounts = progressAmounts(lines, mode, { percentage, custom: customCents });
  const total = progressTotal(amounts);
  const over = mode === 'lines' ? overRemaining(lines, customCents) : [];
  const invalid = progressError(mode, amounts, percentage);

  const submit = async () => {
    if (invalid) {
      setError(invalid);
      return;
    }
    if (!invoiceDate || !dueDate) {
      setError('Enter the invoice and due dates.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { invoiceId } = await sds().createProgressInvoice(estimateId, {
        body: progressBody(mode, amounts, percentage),
        invoiceDate,
        dueDate,
        invoiceNo,
      });
      await Promise.all(SALES_DOC_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`Invoice created for ${formatMoney(total, { symbol: true })}.`);
      onClose();
      void navigate({ to: '/invoices/$id', params: { id: invoiceId } });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-1 text-[13px] font-medium text-muted">Invoice for</legend>
        <div className="flex flex-wrap gap-4">
          {MODES.map((m) => (
            <label key={m.value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="progress-mode"
                value={m.value}
                checked={mode === m.value}
                onChange={() => setMode(m.value)}
              />
              {m.label}
            </label>
          ))}
        </div>
      </fieldset>
      {mode === 'percentage' ? (
        <div className="w-40">
          <Label htmlFor="progress-pct">Percentage</Label>
          <Input
            id="progress-pct"
            inputMode="decimal"
            className="num"
            value={pctText}
            onChange={(e) => setPctText(e.target.value)}
            placeholder="e.g. 40"
          />
        </div>
      ) : null}
      <table className="w-full text-sm" aria-label="Estimate lines">
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
            <th className="py-1.5 font-semibold">Description</th>
            <th className="py-1.5 text-right font-semibold">Estimate amount</th>
            <th className="py-1.5 text-right font-semibold">Invoiced to date</th>
            <th className="py-1.5 text-right font-semibold">Remaining</th>
            <th className="py-1.5 text-right font-semibold">Amount to invoice</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.index} className="border-b border-border">
              <td className="py-1.5">{l.description || `Line ${l.index}`}</td>
              <td className="num py-1.5 text-right">{formatMoney(l.amount)}</td>
              <td className="num py-1.5 text-right">{formatMoney(l.invoicedToDate)}</td>
              <td className="num py-1.5 text-right">{formatMoney(l.remaining)}</td>
              <td className="py-1.5 text-right">
                {mode === 'lines' ? (
                  <>
                    <Input
                      aria-label={`Amount to invoice, line ${l.index}`}
                      className="num ml-auto w-32 text-right"
                      inputMode="decimal"
                      disabled={l.remaining <= 0}
                      aria-invalid={over.includes(l.index) || undefined}
                      value={custom[l.index] ?? ''}
                      onChange={(e) => setCustom({ ...custom, [l.index]: e.target.value })}
                    />
                    {over.includes(l.index) ? (
                      <span className="text-xs text-warning">Capped at {formatMoney(l.remaining)}</span>
                    ) : null}
                  </>
                ) : (
                  <span className="num">{formatMoney(amounts[l.index] ?? 0)}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4} className="py-2 text-right font-medium">
              Invoice total before discount and tax
            </td>
            <td className="num py-2 text-right font-semibold" aria-live="polite">
              {formatMoney(total, { symbol: true })}
            </td>
          </tr>
        </tfoot>
      </table>
      <div className="grid grid-cols-3 gap-4">
        <div>
          <Label htmlFor="progress-date">Invoice date</Label>
          <Input
            id="progress-date"
            type="date"
            value={invoiceDate}
            onChange={(e) => setInvoiceDate(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="progress-due">Due date</Label>
          <Input id="progress-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="progress-no">Invoice no.</Label>
          <Input
            id="progress-no"
            className="num"
            placeholder="Automatic"
            value={invoiceNo}
            onChange={(e) => setInvoiceNo(e.target.value)}
          />
        </div>
      </div>
      <FormAlert>{error}</FormAlert>
      <div className="flex items-center justify-between gap-2">
        {untouched ? (
          <Link
            to="/invoices/new"
            search={{ fromEstimate: estimateId }}
            className="text-sm text-primary hover:underline"
            onClick={onClose}
          >
            Open the whole estimate as an invoice to edit first
          </Link>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            Create invoice
          </Button>
        </div>
      </div>
    </div>
  );
}
