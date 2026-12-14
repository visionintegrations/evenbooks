import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ATTACHMENT_KEYS,
  unlinkRemoved,
  type AttachmentFile,
  type AttachmentModelRef,
} from '@/data/attachments';
import { attachmentKeys } from './attachment-logic';

/**
 * Attachment state of a transaction form. The form sends `keys()` on every save (the engine links new files and, on
 * edit, unlinks files left out); `afterSave` also unlinks removed files through Evenbooks, since the engine's own
 * unlink on edit is not awaited, and refreshes the Attachments list.
 */
export function useFormAttachments(
  modelRef: AttachmentModelRef,
  recordId: string | null,
  initial: AttachmentFile[] = [],
) {
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<AttachmentFile[]>(initial);
  return {
    files,
    setFiles,
    keys: () => attachmentKeys(files),
    reset: (to: AttachmentFile[] = initial) => setFiles(to),
    afterSave: async (savedId: string) => {
      if (recordId) {
        try {
          await unlinkRemoved(attachmentKeys(initial), attachmentKeys(files), modelRef, savedId);
        } catch {
          // The engine's edit has already unlinked them (or will); the list refresh below shows the result.
        }
      }
      void queryClient.invalidateQueries({ queryKey: ATTACHMENT_KEYS.all });
    },
  };
}
