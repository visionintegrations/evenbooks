/**
 * Print or Preview and Save and send for one sales form (M8 P3). Returns the actions, the dialog element to
 * render, and the form's latest "sent" record.
 *
 * A new form gets its id only after the first save, and the page then remounts on `/…/$id`, so "Save and send"
 * on a new form leaves a one-shot marker in sessionStorage that the remounted page picks up.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/components/ui/toast';
import { sendApi, sendQueries, SEND_KINDS, type SendDocKind } from '@/data/send';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { openPdf } from './open-pdf';
import { SendFormDialog } from './SendFormDialog';

const PENDING_KEY = 'evenbooks.sendAfterSave';

/** Ask the page that opens next for `kind`/`id` to open the send dialog. */
export function markPendingSend(kind: SendDocKind, id: string) {
  try {
    sessionStorage.setItem(PENDING_KEY, `${kind}:${id}`);
  } catch {
    /* storage blocked: the user clicks Send again */
  }
}

function consumePendingSend(kind: SendDocKind, id: string | null): boolean {
  if (!id) return false;
  try {
    if (sessionStorage.getItem(PENDING_KEY) !== `${kind}:${id}`) return false;
    sessionStorage.removeItem(PENDING_KEY);
    return true;
  } catch {
    return false;
  }
}

/** "Sent 12/14/2026" from a `YYYY-MM-DD HH:mm:ss` timestamp. */
export const sentLabel = (sentAt: string) => `Sent ${formatDate(sentAt.slice(0, 10))}`;

export function useSendPrint(kind: SendDocKind, docId: string | null, docLabel: string, enabled: boolean) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(() => enabled && consumePendingSend(kind, docId));
  const sent = useQuery(sendQueries.sentMails(kind, enabled && docId ? [docId] : []));
  const label = SEND_KINDS[kind].label;

  const printPreview = async () => {
    if (!docId) return;
    try {
      const how = await openPdf(() => sendApi.pdf(kind, docId), `${label} ${docLabel}.pdf`);
      if (how === 'download') toast(`${label} ${docLabel} downloaded as PDF.`, 'info');
    } catch (e) {
      toast(`Could not open the PDF: ${errorMessage(e)}`, 'error');
    }
  };

  const dialog =
    open && docId ? (
      <SendFormDialog
        title={`Send ${label.toLowerCase()} ${docLabel}`}
        loadDraft={() => sendApi.mailDraft(kind, docId)}
        onSend={async (draft) => {
          await sendApi.send(kind, docId, draft);
          setOpen(false);
          toast(`${label} ${docLabel} is on its way to ${draft.to.join(', ')}.`);
          // The engine sends from a queue; the sent record appears a moment later (or later still under load).
          for (const ms of [4000, 10_000, 20_000])
            setTimeout(
              () => void queryClient.invalidateQueries({ queryKey: ['send', 'sent-mails', kind] }),
              ms,
            );
        }}
        onClose={() => setOpen(false)}
      />
    ) : null;

  return { printPreview, openSend: () => setOpen(true), dialog, sent: sent.data?.[0] ?? null };
}
