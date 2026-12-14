/**
 * The email panel behind "Save and send" (M8 P3, design/m8-p3-send-print.md): To, Cc, Subject, Message and
 * "Attach PDF", prefilled from the engine's mail defaults. When the server has no SMTP set up it says so and
 * Send stays off, instead of the engine queueing a mail that can never go out.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { sendQueries, type MailDraft } from '@/data/send';
import { errorMessage } from '@/lib/api/errors';
import { draftError, formatAddresses, parseAddresses } from './send-logic';

export interface SendFormDialogProps {
  title: string;
  /** Short line under the title, e.g. which customers are skipped. */
  description?: string;
  loadDraft: () => Promise<MailDraft>;
  /** Batch mode (statements): each recipient gets their own copy, so To and Cc are replaced by this note. */
  recipientsNote?: string;
  onSend: (draft: MailDraft) => Promise<void>;
  onClose: () => void;
}

export function SendFormDialog({
  title,
  description,
  loadDraft,
  recipientsNote,
  onSend,
  onClose,
}: SendFormDialogProps) {
  const configured = useQuery(sendQueries.mailConfigured());
  const [loaded, setLoaded] = useState(false);
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [attachPdf, setAttachPdf] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    loadDraft()
      .then((d) => {
        if (!live) return;
        setTo(formatAddresses(d.to));
        setCc(formatAddresses(d.cc));
        setSubject(d.subject);
        setMessage(d.message);
        setAttachPdf(d.attachPdf);
      })
      .catch((e) => live && setError(errorMessage(e)))
      .finally(() => live && setLoaded(true));
    return () => {
      live = false;
    };
    // Load once per dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const noSmtp = configured.data === false;
  // Send waits for the SMTP status, and stays off if it cannot be read.
  const smtpUnknown = configured.data === undefined;

  const send = async () => {
    const draft: MailDraft = { to: parseAddresses(to), cc: parseAddresses(cc), subject, message, attachPdf };
    const err = draftError(draft, { requireTo: !recipientsNote });
    if (err) return setError(err);
    setBusy(true);
    setError(null);
    try {
      await onSend(draft);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent title={title} description={description} className="w-[min(600px,94vw)]">
        {!loaded ? (
          <Loading label="Preparing the email…" />
        ) : (
          <div className="space-y-3">
            {noSmtp ? (
              <p role="alert" className="rounded-md border border-warning/40 bg-warning-soft p-2 text-sm">
                Email is not set up on this server, so nothing can be sent yet. Ask your administrator to
                configure SMTP. You can still use Print or Preview.
              </p>
            ) : null}
            {recipientsNote ? (
              <p className="text-sm text-muted">{recipientsNote}</p>
            ) : (
              <>
                <div>
                  <Label htmlFor="send-to">To</Label>
                  <Input
                    id="send-to"
                    value={to}
                    placeholder="Separate addresses with commas"
                    onChange={(e) => setTo(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="send-cc">Cc</Label>
                  <Input id="send-cc" value={cc} onChange={(e) => setCc(e.target.value)} />
                </div>
              </>
            )}
            <div>
              <Label htmlFor="send-subject">Subject</Label>
              <Input id="send-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="send-message">Message</Label>
              <Textarea
                id="send-message"
                rows={6}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                id="send-attach"
                checked={attachPdf}
                onCheckedChange={(v) => setAttachPdf(v === true)}
              />
              Attach PDF
            </label>
            <FormAlert>{error}</FormAlert>
            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button variant="secondary" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy || noSmtp || smtpUnknown} onClick={() => void send()}>
                {busy ? 'Sending…' : 'Send'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
