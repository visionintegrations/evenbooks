import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { fxQ } from '@/data/queries';
import { ds } from '@/data/source';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { settingsAccess, useCan } from '@/lib/permissions';
import { multiCurrencyLabel } from './settings-model';
import { SettingRow, UnavailableRow, useSettingsEdit } from './SettingsSection';

/**
 * Settings → Advanced → Currency (M8-FX slice 2). Home currency is read-only. Multi-currency is turned on with a
 * confirmation and has no "off" in the web app: once contacts or accounts use other currencies the engine keeps it
 * on, and the home currency is locked either way.
 */
export function CurrencySettingsSection({ homeCurrency }: { homeCurrency: string }) {
  const fx = useQuery(fxQ.settings());
  const can = useCan();
  const { editing } = useSettingsEdit();
  const [confirming, setConfirming] = useState(false);
  const label = multiCurrencyLabel(fx.isError ? null : fx.data);
  const on = Boolean(fx.data?.enabled);
  return (
    <section aria-label="Currency" className="border-b border-border px-5 py-4 last:border-b-0">
      <div className="flex items-start gap-4">
        <h3 className="w-48 shrink-0 pt-1.5 text-sm font-semibold">Currency</h3>
        <div className="min-w-0 flex-1">
          <dl>
            <SettingRow label="Home currency">{fx.data?.baseCurrency || homeCurrency}</SettingRow>
            {label === null ? (
              <UnavailableRow label="Multi-currency" note="Needs multi-currency on the server" />
            ) : (
              <SettingRow label="Multi-currency">{label}</SettingRow>
            )}
          </dl>
          {on ? (
            <p className="mt-2 text-sm">
              <Link to="/currencies" className="text-primary hover:underline">
                Currencies and exchange rates
              </Link>
            </p>
          ) : null}
          {fx.data && !on && settingsAccess(can).accounting ? (
            <Button className="mt-2" disabled={editing !== null} onClick={() => setConfirming(true)}>
              Turn on multi-currency
            </Button>
          ) : null}
        </div>
      </div>
      <EnableDialog
        open={confirming}
        onOpenChange={setConfirming}
        home={fx.data?.baseCurrency || homeCurrency}
      />
    </section>
  );
}

function EnableDialog({
  open,
  onOpenChange,
  home,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  home: string;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enable = async () => {
    setSaving(true);
    setError(null);
    try {
      await ds().enableMultiCurrency();
      await queryClient.invalidateQueries({ queryKey: ['fx'] });
      toast(`Multi-currency is on.${sample ? ' Sample data: nothing was sent to the server.' : ''}`);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title="Turn on multi-currency?" className="w-[min(520px,92vw)]">
          <div className="space-y-2 text-sm">
            <p>
              Customers, vendors and bank, cash and credit card accounts can then use other currencies. Their
              transactions are recorded in {home || 'your home currency'} at the exchange rate you enter.
            </p>
            <p className="font-medium">
              This can’t be undone here, and your home currency ({home || '—'}) can no longer be changed.
            </p>
          </div>
          <div className="mt-3">
            <FormAlert>{error}</FormAlert>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={() => void enable()}>
              {saving ? 'Turning on…' : 'Turn on'}
            </Button>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
