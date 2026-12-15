/** The three build steps with their state, shared by first-time setup and Add a company. */
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { BUILD_STEPS, type BuildStep } from './setup-logic';

export function BuildProgress({
  step,
  ready,
  readyText,
}: {
  step: BuildStep;
  ready: boolean;
  readyText: string;
}) {
  return (
    <>
      <ol className="space-y-3" aria-label="Setup progress">
        {BUILD_STEPS.map((label, i) => {
          const done = ready || i < step;
          const current = !ready && i === step;
          return (
            <li
              key={label}
              className={cn('flex items-center gap-3 text-sm', done || current ? 'text-fg' : 'text-subtle')}
              aria-current={current ? 'step' : undefined}
            >
              {done ? (
                <Check aria-hidden className="size-5 text-positive" />
              ) : current ? (
                <span
                  aria-hidden
                  className="size-5 animate-spin rounded-full border-2 border-border-strong border-t-primary"
                />
              ) : (
                <span aria-hidden className="size-5 rounded-full border-2 border-border" />
              )}
              {label}
            </li>
          );
        })}
      </ol>
      <p role="status" className="mt-5 text-sm text-muted">
        {ready ? readyText : 'This usually takes under a minute. You can keep this page open.'}
      </p>
    </>
  );
}
