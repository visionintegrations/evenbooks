import { AlertCircle, AlertTriangle } from 'lucide-react';
import type { RowIssue } from './types';

/** A row's errors (red) and warnings (amber), each with an icon and a word, never colour alone. */
export function IssuesCell({ issues }: { issues: RowIssue[] }) {
  if (!issues.length) return <span className="text-muted">None</span>;
  return (
    <ul className="space-y-0.5">
      {issues.map((issue, i) =>
        issue.kind === 'error' ? (
          <li key={i} className="flex items-start gap-1 text-danger">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              <span className="font-semibold">Error: </span>
              {issue.text}
            </span>
          </li>
        ) : (
          <li key={i} className="flex items-start gap-1 text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              <span className="font-semibold">Warning: </span>
              {issue.text}
            </span>
          </li>
        ),
      )}
    </ul>
  );
}
