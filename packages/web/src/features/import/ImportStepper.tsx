import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';

export type WizardStage = 'upload' | 'check' | 'summary';

const STAGES: { stage: WizardStage; label: string }[] = [
  { stage: 'upload', label: 'Upload' },
  { stage: 'check', label: 'Check' },
  { stage: 'summary', label: 'Import' },
];

/** The wizard's step header; the current step carries aria-current="step". */
export function ImportStepper({ stage }: { stage: WizardStage }) {
  const current = STAGES.findIndex((s) => s.stage === stage);
  return (
    <ol aria-label="Import progress" className="flex items-center gap-2 text-sm">
      {STAGES.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s.stage} aria-current={active ? 'step' : undefined} className="flex items-center gap-2">
            {i > 0 ? <span aria-hidden className="h-px w-8 bg-border-strong" /> : null}
            <span
              aria-hidden
              className={cn(
                'flex size-6 items-center justify-center rounded-full border text-xs font-semibold',
                active && 'border-primary bg-primary text-primary-fg',
                done && 'border-primary bg-primary-soft text-primary',
                !active && !done && 'border-border-strong text-muted',
              )}
            >
              {done ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn(active ? 'font-semibold' : 'text-muted')}>
              {s.label}
              {done ? <span className="sr-only"> (done)</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
