import { useState } from 'react';
import { Badge } from '@/components/ui/misc';
import { useIsSampleData } from '@/data/use-sample-data';
import {
  abilityReason,
  IMPORT_STEPS,
  MORE_LIST_STEPS,
  OPENING_BALANCES_PATH,
  TRANSACTION_STEPS,
} from './import-logic';
import { readStatuses } from './import-status';
import { ImportStepCard } from './ImportStepCard';
import { useImportAbilities } from './use-import-abilities';

const OPEN_ITEMS_NOTE =
  'Open invoices and bills post against Opening Balance Equity; set the conversion date first.';

/** Import data (`/migration`): the ordered steps for moving lists and open items over from QuickBooks Online. */
export function ImportHubPage() {
  const sample = useIsSampleData();
  const abilities = useImportAbilities();
  const [statuses] = useState(readStatuses);

  return (
    <div className="mx-auto max-w-[900px] px-6 py-5">
      <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
        Import data {sample ? <Badge tone="warning">Sample data</Badge> : null}
      </h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Bring your lists and open balances over from QuickBooks Online. Import in the order below; each step
        can be re-run safely.
      </p>
      {sample ? (
        <p className="mt-2 max-w-3xl text-sm text-muted">
          This is the sample company: each step shows example results, and nothing is saved.
        </p>
      ) : null}

      <ol aria-label="Import steps" className="mt-5 space-y-3">
        {IMPORT_STEPS.map((step) => (
          <li key={step.resource}>
            <ImportStepCard
              order={step.order}
              title={step.title}
              hint={
                <>
                  Export the <span className="font-medium text-fg">{step.exportHint}</span> from QuickBooks
                  Online as CSV or Excel.
                </>
              }
              to={`/migration/${step.resource}`}
              disabledReason={abilityReason(step, abilities[step.resource], 'check')}
              status={statuses[step.resource] ?? null}
              note={step.needsJournal ? OPEN_ITEMS_NOTE : undefined}
            />
          </li>
        ))}
        <li>
          <ImportStepCard
            order={IMPORT_STEPS.length + 1}
            title="Opening balances"
            hint="Enter the remaining account balances as of your conversion date, so the books start where QuickBooks Online left off."
            to={OPENING_BALANCES_PATH}
            disabledReason={abilities.openingBalances ? null : "Your role can't add journal entries."}
            action="Open"
          />
        </li>
      </ol>

      <h2 className="mt-8 text-lg font-semibold tracking-tight">More lists</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Product categories and sales tax rates. A name or code that already exists is matched, so importing
        the same file again changes nothing; an existing tax rate is never changed by an import.
      </p>
      <ol aria-label="More list import steps" className="mt-3 space-y-3">
        {MORE_LIST_STEPS.map((step) => (
          <li key={step.resource}>
            <ImportStepCard
              order={step.order}
              title={step.title}
              hint={
                <>
                  Use a CSV or Excel file with one row per record, such as the{' '}
                  <span className="font-medium text-fg">{step.exportHint}</span> from QuickBooks Online.
                </>
              }
              to={`/migration/${step.resource}`}
              disabledReason={abilityReason(step, abilities[step.resource], 'check')}
              status={statuses[step.resource] ?? null}
              idPrefix="import-list"
            />
          </li>
        ))}
      </ol>

      <h2 className="mt-8 text-lg font-semibold tracking-tight">Transactions</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Bring over past transactions after your lists. Each transaction posts through the same rules as one
        entered by hand; journal entries must balance, and payments never pay more than an invoice or bill
        still owes. Transactions dated on or before your opening balances may count twice, so the check step
        flags them.
      </p>
      <ol aria-label="Transaction import steps" className="mt-3 space-y-3">
        {TRANSACTION_STEPS.map((step) => (
          <li key={step.resource}>
            <ImportStepCard
              order={step.order}
              title={step.title}
              hint={
                <>
                  Use a CSV or Excel file with one row per line, such as the{' '}
                  <span className="font-medium text-fg">{step.exportHint}</span> from QuickBooks Online.
                </>
              }
              to={`/migration/${step.resource}`}
              disabledReason={abilityReason(step, abilities[step.resource], 'check')}
              status={statuses[step.resource] ?? null}
              idPrefix="import-txn"
            />
          </li>
        ))}
      </ol>
    </div>
  );
}
