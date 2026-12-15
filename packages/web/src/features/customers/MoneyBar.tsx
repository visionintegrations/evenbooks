import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';

export interface MoneyBarSegment<T extends string> {
  id: T;
  group: string;
  label: string;
  amount: number;
  count: number;
  tone: 'info' | 'primary' | 'danger' | 'warning' | 'positive';
  /** M8-FX: foreign amounts left out of `amount` because no exchange rate is stored for them. */
  unconverted?: number;
}

const TONE: Record<MoneyBarSegment<string>['tone'], string> = {
  info: 'bg-info',
  primary: 'bg-primary',
  danger: 'bg-danger',
  warning: 'bg-warning',
  positive: 'bg-positive',
};

/**
 * Money bar (spec 4.0): coloured segments with amount and count, grouped (Unbilled / Unpaid / Paid).
 * Clicking a segment filters the table; clicking it again clears the filter.
 */
export function MoneyBar<T extends string>({
  segments,
  active,
  onSelect,
  className,
}: {
  segments: MoneyBarSegment<T>[];
  active: T | null;
  onSelect: (id: T | null) => void;
  className?: string;
}) {
  const groups = [...new Set(segments.map((s) => s.group))];
  return (
    <div
      className={cn('flex gap-1 overflow-x-auto rounded-lg border border-border bg-surface p-3', className)}
      role="group"
      aria-label="Money bar"
    >
      {groups.map((g) => (
        <div key={g} className="flex min-w-0 flex-1 flex-col">
          <p className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-subtle">{g}</p>
          <div className="flex gap-1">
            {segments
              .filter((s) => s.group === g)
              .map((s) => {
                const isActive = active === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onSelect(isActive ? null : s.id)}
                    className={cn(
                      'min-w-0 flex-1 rounded-md px-1 pb-1.5 pt-1 text-left transition-colors hover:bg-surface-hover',
                      isActive && 'bg-primary-soft ring-1 ring-primary',
                    )}
                  >
                    <p className="num truncate text-[17px] font-semibold">
                      {formatMoney(s.amount, { symbol: true, withoutCents: true })}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {s.count} {s.label.toUpperCase()}
                    </p>
                    {s.unconverted ? (
                      <p
                        className="truncate text-xs text-subtle"
                        title="No exchange rate is stored for these foreign amounts, so they are left out of the total."
                      >
                        {s.unconverted} not converted
                      </p>
                    ) : null}
                    <div className={cn('mt-1.5 h-1.5 rounded-full', TONE[s.tone])} />
                  </button>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );
}
