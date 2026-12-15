import { useQuery } from '@tanstack/react-query';
import { Label, Select } from '@/components/ui/input';
import { fxQ } from '@/data/queries';
import { showCurrencyPicker, sortCurrencies } from './fx-model';

/**
 * M8-FX slice 2: the currency picker on customer, vendor and account forms. Renders nothing while multi-currency
 * is off (or the engine has no multi-currency module). `locked`: the record is saved, so its currency is fixed.
 */
export function CurrencyField({
  id,
  value,
  onChange,
  locked,
  lockedNote,
  error,
  className,
}: {
  id: string;
  /** Currency code ('' while the home currency is still loading). */
  value: string;
  onChange: (code: string) => void;
  locked: boolean;
  /** Shown under a locked picker. */
  lockedNote: string;
  error?: string;
  className?: string;
}) {
  const fx = useQuery(fxQ.settings());
  const list = useQuery({ ...fxQ.currencies(), enabled: showCurrencyPicker(fx.data) });
  if (!showCurrencyPicker(fx.data)) return null;
  const currencies = sortCurrencies(list.data ?? []);
  const codes = currencies.map((c) => c.code);
  // A saved record may use a currency that was since removed from the list: keep it visible.
  const options =
    value && !codes.includes(value) ? [{ code: value, name: value }, ...currencies] : currencies;
  return (
    <div className={className}>
      <Label htmlFor={id}>Currency</Label>
      <Select
        id={id}
        value={value}
        disabled={locked}
        aria-invalid={Boolean(error)}
        aria-describedby={locked ? `${id}-note` : undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((c) => (
          <option key={c.code} value={c.code}>
            {c.code === c.name ? c.code : `${c.code} - ${c.name}`}
          </option>
        ))}
      </Select>
      {locked ? (
        <p id={`${id}-note`} className="mt-1 text-xs text-muted">
          {lockedNote}
        </p>
      ) : null}
      {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
    </div>
  );
}
