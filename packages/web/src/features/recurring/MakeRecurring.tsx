import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { ds } from '@/data/source';
import type { RecurringSource } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { RecurringScheduleDialog } from './RecurringScheduleDialog';
import { blankSchedule } from './recurring-schedule';

/**
 * "Make recurring" in a transaction form's footer (spec 9.3): checks the form, then opens the schedule
 * header and saves the form's transaction as a template. The form itself is not saved.
 */
export function MakeRecurringButton({
  txnLabel,
  defaultName,
  buildSource,
  className = 'ml-2',
  variant = 'footer',
}: {
  txnLabel: string;
  defaultName: string;
  /** The form's transaction, or null when the form has errors (the form shows them). */
  buildSource: () => RecurringSource | null | Promise<RecurringSource | null>;
  className?: string;
  variant?: 'footer' | 'ghost';
}) {
  const [source, setSource] = useState<RecurringSource | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();

  return (
    <>
      <Button
        variant={variant}
        className={className}
        onClick={async () => {
          const s = await buildSource();
          if (s) setSource(s);
        }}
      >
        Make recurring
      </Button>
      <RecurringScheduleDialog
        open={source !== null}
        onOpenChange={(open) => !open && setSource(null)}
        title={`Recurring ${txnLabel.toLowerCase()}`}
        txnLabel={txnLabel}
        initial={blankSchedule(defaultName)}
        onSave={async (schedule) => {
          if (!source) return;
          await ds().createRecurring(source, schedule);
          await queryClient.invalidateQueries({ queryKey: ['recurring'] });
          toast(
            `Recurring template “${schedule.name}” saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
          );
        }}
      />
    </>
  );
}

/** A link back to the list, for screens that mention templates. */
export function RecurringListLink() {
  return (
    <Link to="/recurring" className="text-sm font-medium text-primary hover:underline">
      Recurring transactions
    </Link>
  );
}
