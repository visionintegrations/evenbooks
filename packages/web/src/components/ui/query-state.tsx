import type { ReactNode } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Button } from './button';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';

/** Loading placeholder for a page or panel. */
export function Loading({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('flex items-center gap-2 p-10 text-muted', className)}>
      <Loader2 className="size-4 animate-spin" aria-hidden /> {label}
    </div>
  );
}

/** Error panel with a retry button. */
export function LoadError({
  error,
  onRetry,
  title = 'We couldn’t load this.',
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn('mx-auto max-w-xl rounded-md border border-danger/40 bg-danger-soft p-4', className)}
    >
      <p className="flex items-center gap-2 font-medium text-danger">
        <AlertTriangle className="size-4" aria-hidden /> {title}
      </p>
      <p className="mt-1 text-sm text-fg">{errorMessage(error)}</p>
      {onRetry ? (
        <Button size="sm" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

/** Form-level alert for a failed save (field errors show under their fields). */
export function FormAlert({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-sm"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div>{children}</div>
    </div>
  );
}
