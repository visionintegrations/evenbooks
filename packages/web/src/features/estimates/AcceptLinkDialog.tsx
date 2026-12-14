import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { sds } from '@/data/sales-docs';
import { sq } from '@/data/sales-docs-queries';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';

/**
 * The customer acceptance link of an estimate: show and copy the current one (reading never rotates it), create a
 * new one (which turns the old one off), or turn it off.
 */
export function AcceptLinkDialog({
  estimateId,
  estimateNo,
  onClose,
}: {
  estimateId: string;
  estimateNo: string;
  onClose: () => void;
}) {
  const link = useQuery(sq.acceptanceLink(estimateId));
  const queryClient = useQueryClient();
  const toast = useToast();
  const [expiry, setExpiry] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: ['estimates'] });
      toast(done);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied.');
    } catch {
      setError('Copying is blocked in this browser. Select the link and copy it.');
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Acceptance link for estimate ${estimateNo}`}
        description="Anyone with this link can view the estimate and accept or decline it, without signing in."
      >
        {link.isError ? (
          <LoadError error={link.error} onRetry={() => void link.refetch()} />
        ) : link.isPending ? (
          <Loading label="Loading link…" />
        ) : (
          <div className="space-y-4">
            {link.data ? (
              <div>
                <Label htmlFor="accept-link">Current link</Label>
                <div className="flex gap-2">
                  <Input id="accept-link" readOnly value={link.data.url} onFocus={(e) => e.target.select()} />
                  <Button onClick={() => void copy(link.data!.url)}>Copy</Button>
                </div>
                {link.data.expiresAt ? (
                  <p className="mt-1 text-xs text-muted">
                    Works until {formatDate(link.data.expiresAt.slice(0, 10))}.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted">This estimate has no active link.</p>
            )}
            <div className="flex flex-wrap items-end gap-3 border-t border-border pt-4">
              <div>
                <Label htmlFor="accept-expiry">Expires on (optional)</Label>
                <Input
                  id="accept-expiry"
                  type="date"
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                />
              </div>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  if (link.data && !window.confirm('A new link turns off the current one. Continue?')) return;
                  void run(
                    () => sds().createAcceptanceLink(estimateId, expiry || undefined),
                    'New link created.',
                  );
                }}
              >
                {link.data ? 'Create a new link' : 'Create link'}
              </Button>
              {link.data ? (
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => void run(() => sds().revokeAcceptanceLink(estimateId), 'Link turned off.')}
                >
                  Turn off link
                </Button>
              ) : null}
            </div>
            {link.data ? (
              <p className="text-xs text-muted">Creating a new link stops the current one from working.</p>
            ) : null}
            <FormAlert>{error}</FormAlert>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
