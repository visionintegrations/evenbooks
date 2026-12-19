import { DOCS_URL } from './links';
import { AppName } from '@/components/brand/AppName';

/** Gear → Privacy: what this install keeps, who sees it and what leaves it. */
export function PrivacyPage() {
  return (
    <div className="mx-auto max-w-2xl px-6 py-5 text-sm">
      <h1 className="text-2xl font-semibold tracking-tight">Privacy</h1>
      <p className="mt-3">
        <AppName /> runs on servers chosen by whoever installed it (the operator), not by the <AppName />{' '}
        project. The project never receives your books.
      </p>
      <h2 className="mt-5 text-base font-semibold">What is stored</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Your company’s records (contacts, transactions, settings) in the operator’s database.</li>
        <li>Files you attach, in the operator’s file storage.</li>
        <li>Sign-in details for each user: name, email, a hashed password and two-step settings.</li>
        <li>An audit log of changes to the books, with who made each change.</li>
      </ul>
      <h2 className="mt-5 text-base font-semibold">Who can see it</h2>
      <p className="mt-2">
        Only users invited to this company, limited by their role, and the operator who runs the servers.
      </p>
      <h2 className="mt-5 text-base font-semibold">What leaves this install</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Emails you send (invoices, statements, invitations) go through the operator’s mail service.</li>
        <li>
          Bank feeds and online payments, only if the operator connects a provider and you turn them on.
        </li>
        <li>
          Third-party usage tracking and error reporting are off unless the operator sets them up with their
          own keys.
        </li>
      </ul>
      <p className="mt-5 text-muted">
        Questions about your data, exports or deletion go to the operator of this install. Technical details
        are in the{' '}
        <a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-primary hover:underline">
          documentation
        </a>
        .
      </p>
    </div>
  );
}
