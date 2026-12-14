import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { att, ATTACHMENT_KEYS, attachmentQueries, type AttachmentFile } from '@/data/attachments';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { errorMessage } from '@/lib/api/errors';
import { AttachmentsBox } from './AttachmentsBox';

/**
 * Notes/attachments of a customer or vendor (spec 4.2, 4.3). No form save here: an upload is attached to the
 * contact at once and Remove takes it off (the file stays on the Attachments page).
 */
export function ContactAttachments({ kind, contactId }: { kind: 'Customer' | 'Vendor'; contactId: string }) {
  const filter = { modelRef: kind, modelId: contactId } as const;
  const files = useQuery(attachmentQueries.list(filter));
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ATTACHMENT_KEYS.all });

  const onChange = async (next: AttachmentFile[]) => {
    setError(null);
    const before = files.data ?? [];
    const keep = new Set(next.map((f) => f.key));
    const had = new Set(before.map((f) => f.key));
    try {
      for (const f of next.filter((x) => !had.has(x.key))) await att().link(f.key, kind, contactId);
      for (const f of before.filter((x) => !keep.has(x.key))) await att().unlink(f.key, kind, contactId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      await refresh();
    }
  };

  if (files.isError) return <LoadError error={files.error} onRetry={() => void files.refetch()} />;
  if (!files.data) return <Loading label="Loading attachments…" />;
  return (
    <section aria-label={`${kind} attachments`} className="max-w-xl">
      <FormAlert>{error}</FormAlert>
      <AttachmentsBox files={files.data} onChange={(next) => void onChange(next)} />
    </section>
  );
}
