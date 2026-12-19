import { DOCS_URL, FEEDBACK_URL } from './links';
import { AppName } from '@/components/brand/AppName';

/** Gear → Feedback: where to report a problem or suggest an improvement. */
export function FeedbackPage() {
  return (
    <div className="mx-auto max-w-2xl px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Feedback</h1>
      <p className="mt-3 text-sm">
        <AppName /> is open source and built in the open. If something is broken, confusing or missing, tell
        us: every report is read, and good ideas often come from people moving over from another product.
      </p>
      <ul className="mt-4 space-y-3 text-sm">
        <li>
          <a
            href={FEEDBACK_URL}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-primary hover:underline"
          >
            Report a problem or suggest a feature
          </a>
          <p className="text-muted">
            Say what you did, what you expected and what happened instead. Leave out customer names, amounts
            and anything else private.
          </p>
        </li>
        <li>
          <a
            href={DOCS_URL}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-primary hover:underline"
          >
            Read the documentation
          </a>
          <p className="text-muted">Installing, upgrading, backups and how the features work.</p>
        </li>
      </ul>
      <p className="mt-4 text-sm text-muted">
        If your company uses an install run by someone else, they may have their own support contact; ask them
        first.
      </p>
    </div>
  );
}
