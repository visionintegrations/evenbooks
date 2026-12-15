import { Link } from '@tanstack/react-router';
import { Info } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { Badge, Card } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { statusLabel } from './import-status';
import type { ReactNode } from 'react';
import type { StepStatus } from './types';

export interface ImportStepCardProps {
  order: number;
  title: string;
  /** Which QuickBooks Online export to use, or a line about the step. */
  hint: ReactNode;
  to: string;
  /** null when allowed; otherwise why the card is disabled. */
  disabledReason: string | null;
  /** undefined hides the badge (the opening-balances card has its own page). */
  status?: StepStatus | null;
  note?: ReactNode;
  /** Prefix for the card's element and test ids; each numbered list on a page needs its own (step numbers repeat). */
  idPrefix?: string;
  action?: string;
}

/** One numbered step on the import hub: title, export hint, session status and a gated Start link. */
export function ImportStepCard({
  order,
  title,
  hint,
  to,
  disabledReason,
  status,
  note,
  action = 'Start',
  idPrefix = 'import',
}: ImportStepCardProps) {
  const reasonId = `${idPrefix}-step-${order}-reason`;
  const titleId = `${idPrefix}-step-${order}-title`;
  const disabled = disabledReason !== null;
  return (
    <Card
      className={cn('flex items-start gap-4 px-4 py-3.5', disabled && 'opacity-80')}
      aria-labelledby={titleId}
      role="group"
    >
      <span
        aria-hidden
        className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm font-semibold text-primary"
      >
        {order}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={titleId} className="text-[15px] font-semibold">
            <span className="sr-only">Step {order}: </span>
            {title}
          </h2>
          {status !== undefined ? (
            <Badge
              tone={!status ? 'neutral' : status.state === 'checked' ? 'info' : 'positive'}
              data-testid={`${idPrefix}-status-${order}`}
            >
              {statusLabel(status ?? undefined)}
            </Badge>
          ) : null}
        </div>
        <p className="mt-0.5 text-sm text-muted">{hint}</p>
        {note ? (
          <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{note}</span>
          </p>
        ) : null}
        {disabled ? (
          <p id={reasonId} className="mt-1.5 text-xs font-medium text-fg">
            {disabledReason}
          </p>
        ) : null}
      </div>
      {disabled ? (
        <button
          type="button"
          disabled
          aria-describedby={reasonId}
          className={buttonVariants({ variant: 'secondary', size: 'md' })}
        >
          {action}
          <span className="sr-only"> {title}</span>
        </button>
      ) : (
        <Link to={to} className={buttonVariants({ variant: 'primary', size: 'md' })}>
          {action}
          <span className="sr-only"> {title}</span>
        </Link>
      )}
    </Card>
  );
}
