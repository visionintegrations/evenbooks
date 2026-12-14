import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { errorMessage } from '@/lib/api/errors';
import { useInFlight } from '@/lib/use-in-flight';

/**
 * Confirms a void of a received or bill payment. Voiding keeps the payment with zero amounts, puts its amount back
 * on the invoices or bills it paid and reverses its ledger lines on the payment date. Posted payments are never
 * deleted.
 */
export function VoidPaymentDialog({
  title,
  description,
  appliesTo,
  onVoid,
  onDone,
}: {
  title: string;
  description: string;
  /** "invoices" or "bills". */
  appliesTo: string;
  onVoid: (reason: string) => Promise<void>;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();

  const submit = inFlight(async () => {
    setServerError(null);
    setSaving(true);
    try {
      await onVoid(reason);
      onDone();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent title={title} description={description}>
      <p className="text-sm">
        The payment stays on record, marked as voided, with its amount set to zero. The {appliesTo} it paid
        open again, and its journal lines are reversed on the payment date.
      </p>
      <div className="mt-3">
        <Label htmlFor="void-payment-reason">Reason (optional)</Label>
        <Input
          id="void-payment-reason"
          value={reason}
          maxLength={255}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="mt-3">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="danger" disabled={saving} onClick={() => void submit()}>
          Void payment
        </Button>
      </div>
    </DialogContent>
  );
}
