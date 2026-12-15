/**
 * The "More" menu's Void for transaction forms (P4c, design/p4-credits-paid-at-sale.md): an optional reason, a
 * plain explanation, and the engine's refusals (deposited, reconciled, closed books, already voided) in readable
 * text. Voiding keeps the document with zero amounts and reverses its journal lines; nothing is deleted.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { useInFlight } from '@/lib/use-in-flight';

const CODE_TEXT: Record<string, string> = {
  DOCUMENT_ALREADY_VOIDED: 'This transaction is already voided.',
  DOCUMENT_NOT_FOUND: 'This transaction no longer exists.',
  DOCUMENT_RECONCILED:
    'This transaction is part of a finished bank reconciliation. Undo that reconciliation before voiding it.',
  DOCUMENT_MATCHED_TO_BANK:
    'This transaction is matched to a bank feed line. Unmatch it in Bank transactions before voiding it.',
  DOCUMENT_FROM_BANK_FEED:
    'This transaction was added from the bank feed. Undo it in Bank transactions instead.',
  REFUND_RECEIPT_MANAGED: 'This is part of a refund receipt. Open the refund receipt to void it.',
  TRANSACTIONS_DATE_LOCKED: 'The books are closed for this date, so it can’t be voided.',
};

/**
 * Readable text for a refused void. Dependants ("in a bank deposit", "credits applied") keep the engine's own
 * message, which names what to undo first; closing-date refusals share one sentence.
 */
export function voidErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.codes.includes('DOCUMENT_HAS_DEPENDANTS'))
      return err.message || 'Something else depends on this transaction. Remove that first.';
    for (const code of err.codes) {
      if (CODE_TEXT[code]) return CODE_TEXT[code];
      if (code.startsWith('CLOSING_DATE') || code.startsWith('OB_CLOSING_DATE'))
        return 'The books are closed for this date, so it can’t be voided. Ask an admin to reopen the period.';
    }
  }
  return errorMessage(err);
}

export function VoidTxnDialog({
  open,
  what,
  effect,
  onVoid,
  onClose,
  onVoided,
  unapply,
}: {
  open: boolean;
  /** "sales receipt", "refund receipt", … */
  what: string;
  /** One sentence on what the void undoes, in our own words. */
  effect: string;
  onVoid: (reason: string) => Promise<void>;
  onClose: () => void;
  onVoided: () => void;
  /**
   * P4d: when the engine refuses because credits are applied or refunded ("remove those first"), this action is
   * offered right next to the message (for example "Show applied credits").
   */
  unapply?: { label: string; onClick: () => void };
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useInFlight();

  const submit = inFlight(async () => {
    setError(null);
    setBlocked(false);
    setBusy(true);
    try {
      await onVoid(reason);
      setReason('');
      onVoided();
    } catch (err) {
      setError(voidErrorText(err));
      setBlocked(err instanceof ApiError && err.codes.includes('DOCUMENT_HAS_DEPENDANTS'));
    } finally {
      setBusy(false);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setError(null);
          setBlocked(false);
          onClose();
        }
      }}
    >
      <DialogContent title={`Void this ${what}?`} className="w-[min(480px,92vw)]">
        <p className="text-sm">
          The {what} stays on file, marked as voided, with its amounts set to zero. {effect} A void can’t be
          undone.
        </p>
        <div className="mt-3">
          <Label htmlFor="void-txn-reason">Reason (optional)</Label>
          <Input
            id="void-txn-reason"
            value={reason}
            maxLength={255}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <div className="mt-3">
          <FormAlert>{error}</FormAlert>
          {blocked && unapply ? (
            <Button
              className="mt-2"
              onClick={() => {
                setError(null);
                setBlocked(false);
                unapply.onClick();
              }}
            >
              {unapply.label}
            </Button>
          ) : null}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Voiding…' : `Void ${what}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
