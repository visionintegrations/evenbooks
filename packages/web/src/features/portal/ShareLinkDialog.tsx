/**
 * "Share link" (invoice) and "Share portal link" (customer): create a link with an optional expiry date, copy it,
 * or turn it off. Creating a new link replaces the old one. The engine does not hand back an existing link, so the
 * dialog shows a URL only after it creates one.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { onlinePayments, type ShareLink } from '@/data/online-payments';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';

export interface ShareTarget {
  kind: 'invoice' | 'portal';
  id: string;
  /** Invoice number or customer name, for the title. */
  label: string;
}

export function ShareLinkDialog({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  const toast = useToast();
  const [expiry, setExpiry] = useState('');
  const [link, setLink] = useState<ShareLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invoice = target.kind === 'invoice';

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      if (expiry && expiry < todayIso()) throw new Error('Choose an expiry date from today on.');
      const created = invoice
        ? await onlinePayments.createInvoiceLink(target.id, expiry || undefined)
        : await onlinePayments.createPortalLink(target.id, expiry || undefined);
      setLink(created);
      toast('Link created.');
    });

  const revoke = () =>
    run(async () => {
      if (invoice) await onlinePayments.revokeInvoiceLink(target.id);
      else await onlinePayments.revokePortalLink(target.id);
      setLink(null);
      toast('Link turned off.');
    });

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
        title={invoice ? `Share invoice ${target.label}` : `Share portal link for ${target.label}`}
        description={
          invoice
            ? 'Anyone with this link can view the invoice, download it and pay online, without signing in.'
            : 'Anyone with this link can see this customer’s invoices, estimates and statements and pay online, without signing in.'
        }
      >
        <div className="space-y-4">
          {link ? (
            <div>
              <Label htmlFor="share-link-url">Link</Label>
              <div className="flex gap-2">
                <Input id="share-link-url" readOnly value={link.url} onFocus={(e) => e.target.select()} />
                <Button onClick={() => void copy(link.url)}>Copy</Button>
              </div>
              {link.expiresAt ? (
                <p className="mt-1 text-xs text-muted">
                  Works until {formatDate(link.expiresAt.slice(0, 10))}.
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">
              Create a link to send it yourself. Creating a link turns off any earlier one.
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3 border-t border-border pt-4">
            <div>
              <Label htmlFor="share-link-expiry">Expires on (optional)</Label>
              <Input
                id="share-link-expiry"
                type="date"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
              />
            </div>
            <Button variant="primary" disabled={busy} onClick={() => void create()}>
              {link ? 'Create a new link' : 'Create link'}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void revoke()}>
              Turn off link
            </Button>
          </div>
          <FormAlert>{error}</FormAlert>
        </div>
      </DialogContent>
    </Dialog>
  );
}
