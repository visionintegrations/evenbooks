import { Link } from '@tanstack/react-router';
import { CheckCircle2 } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { nextStep } from './import-logic';
import { rowErrorText } from './messages';
import type { ImportStep, QboCommitResult } from './types';

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-border bg-surface px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-xl font-semibold">{value}</dd>
    </div>
  );
}

/** Step 3: what the import did, the rows that failed, and where to go next. */
export function SummaryStep({
  step,
  result,
  onAgain,
}: {
  step: ImportStep;
  result: QboCommitResult;
  onAgain: () => void;
}) {
  const failed = result.rows.filter((r) => r.error);
  const next = nextStep(step.resource);
  const saved = result.created + result.updated + result.matched;

  return (
    <div className="space-y-5">
      <p className="flex items-center gap-2 text-sm" role="status">
        <CheckCircle2 className="size-5 text-positive" aria-hidden />
        <span>
          {saved} of {result.totalRows} {step.noun} {saved === 1 ? 'is' : 'are'} now in Evenbooks.
        </span>
      </p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="Import results">
        <Count label="Created" value={result.created} />
        <Count label="Updated" value={result.updated} />
        <Count label="Linked" value={result.matched} />
        <Count label="Skipped" value={result.skipped} />
        <Count label="Failed" value={result.failed} />
        {/* G38 slice 4: credits imported whose applications did not all go through. */}
        {result.applyFailed ? <Count label="Not fully applied" value={result.applyFailed} /> : null}
      </dl>

      {failed.length ? (
        <section aria-labelledby="import-failed-heading">
          <h2 id="import-failed-heading" className="text-sm font-semibold">
            Rows that couldn't be saved
          </h2>
          <table className="mt-2 w-full max-w-3xl text-sm" aria-label="Failed rows">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                <th className="py-1.5 pr-4 font-semibold">Row #</th>
                <th className="py-1.5 pr-4 font-semibold">Name / No.</th>
                <th className="py-1.5 font-semibold">Problem</th>
              </tr>
            </thead>
            <tbody>
              {failed.map((r) => (
                <tr key={r.row} className="border-b border-border last:border-0">
                  <td className="py-1.5 pr-4">{r.row}</td>
                  <td className="py-1.5 pr-4">{r.key}</td>
                  <td className="py-1.5 text-danger">
                    {rowErrorText({ code: r.error!.code, message: r.error!.message })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <p className="text-sm text-muted">
        Importing the same file again is safe: rows already imported are updated, not added twice.
      </p>
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button onClick={onAgain}>Import again</Button>
        <Link to={next.to} className={buttonVariants({ variant: 'primary' })}>
          Next: {next.label}
        </Link>
        <Link to="/migration" className={buttonVariants({ variant: 'ghost' })}>
          Back to Import data
        </Link>
      </div>
    </div>
  );
}
