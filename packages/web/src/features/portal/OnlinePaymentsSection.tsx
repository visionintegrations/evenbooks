/**
 * The invoice form's "Online payments" section (M7): card / bank transfer / partial payments for this invoice.
 * Shown only when a payment provider is on. A saved invoice loads and saves its own options; a new invoice starts
 * from the company defaults and saves its options right after the invoice is created, only if they were changed.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { onlinePayments, opq, type OnlineOptions } from '@/data/online-payments';

export const sameOptions = (a: OnlineOptions, b: OnlineOptions) =>
  a.card === b.card && a.bank === b.bank && a.allowPartial === b.allowPartial;

export interface OnlinePaymentsState {
  visible: boolean;
  value: OnlineOptions | null;
  setValue: (v: OnlineOptions) => void;
  /** Saves the options for `invoiceId` when they differ from what was loaded (or from the defaults). */
  persist: (invoiceId: string) => Promise<void>;
}

export function useOnlinePayments(invoiceId: string | null, enabled: boolean): OnlinePaymentsState {
  const queryClient = useQueryClient();
  const settings = useQuery({ ...opq.settings(), enabled: enabled && !invoiceId, retry: false });
  const options = useQuery({
    ...opq.invoiceOptions(invoiceId ?? ''),
    enabled: enabled && Boolean(invoiceId),
    retry: false,
  });
  const baseline: OnlineOptions | null = invoiceId
    ? options.data
      ? { card: options.data.card, bank: options.data.bank, allowPartial: options.data.allowPartial }
      : null
    : settings.data
      ? {
          card: settings.data.defaultCard,
          bank: settings.data.defaultBank,
          allowPartial: settings.data.allowPartial,
        }
      : null;
  const visible =
    enabled && (invoiceId ? Boolean(options.data?.providerEnabled) : Boolean(settings.data?.enabled));
  const [value, setValue] = useState<OnlineOptions | null>(null);
  const baseKey = baseline ? `${baseline.card}${baseline.bank}${baseline.allowPartial}` : '';
  useEffect(() => {
    if (baseline) setValue(baseline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseKey, invoiceId]);

  return {
    visible,
    value,
    setValue,
    persist: async (id: string) => {
      if (!visible || !value || !baseline || sameOptions(value, baseline)) return;
      await onlinePayments.saveInvoiceOptions(id, value);
      await queryClient.invalidateQueries({ queryKey: ['online-payments', 'invoice', id] });
    },
  };
}

export function OnlinePaymentsSection({ state }: { state: OnlinePaymentsState }) {
  if (!state.visible || !state.value) return null;
  const v = state.value;
  const set = (patch: Partial<OnlineOptions>) => state.setValue({ ...v, ...patch });
  return (
    <section aria-labelledby="online-payments-heading" className="mt-6 rounded-md border border-border p-4">
      <h2 id="online-payments-heading" className="text-sm font-semibold">
        Online payments
      </h2>
      <p className="mt-0.5 text-xs text-muted">
        How your customer can pay this invoice from its shared link.
      </p>
      <div className="mt-2 flex flex-wrap gap-5 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox checked={v.card} onCheckedChange={(c) => set({ card: c === true })} />
          Card
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={v.bank} onCheckedChange={(c) => set({ bank: c === true })} />
          Bank transfer
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={v.allowPartial} onCheckedChange={(c) => set({ allowPartial: c === true })} />
          Allow partial payments
        </label>
      </div>
    </section>
  );
}
