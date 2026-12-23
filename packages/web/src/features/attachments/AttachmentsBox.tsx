import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Paperclip, X } from 'lucide-react';
import { att, ATTACHMENT_KEYS, attachmentQueries, type AttachmentFile } from '@/data/attachments';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { useWriteLock } from '@/lib/write-lock';
import { ATTACHMENT_ACCEPT, formatSize, uploadErrorMessage, uploadProblem } from './attachment-logic';
import { downloadAttachment } from './download';

/**
 * The Attachments box of a transaction form footer (spec 3.1, 3.11): browse or drop files, each uploads at once and
 * joins the list the form sends on save. Removing a file takes it off this record only; it stays on the
 * Attachments page.
 */
export function AttachmentsBox({
  files,
  onChange,
  className,
}: {
  files: AttachmentFile[];
  onChange: (files: AttachmentFile[]) => void;
  className?: string;
}) {
  const locked = useWriteLock();
  const inputId = useId();
  const queryClient = useQueryClient();
  const status = useQuery(attachmentQueries.status());
  const [uploading, setUploading] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const disabled = status.data?.configured === false;

  const add = async (picked: File[]) => {
    if (!picked.length || disabled) return;
    const errs: string[] = [];
    const added: AttachmentFile[] = [];
    const ok = picked.filter((f) => {
      const p = uploadProblem(f);
      if (p) errs.push(p);
      return !p;
    });
    setUploading(ok.map((f) => f.name));
    for (const f of ok) {
      try {
        added.push(await att().upload(f));
      } catch (err) {
        errs.push(uploadErrorMessage(err, f.name));
      }
    }
    setUploading([]);
    setProblems(errs);
    if (added.length) {
      onChange([...files, ...added]);
      void queryClient.invalidateQueries({ queryKey: ATTACHMENT_KEYS.all });
    }
  };

  const download = async (f: AttachmentFile) => {
    try {
      await downloadAttachment(f.key, f.name);
    } catch (err) {
      setProblems([`${f.name}: ${errorMessage(err)}`]);
    }
  };

  return (
    <div className={className} data-testid="attachments-box">
      <p className="mb-1 text-[13px] font-medium text-muted">Attachments</p>
      <label
        hidden={locked}
        htmlFor={inputId}
        className={cn(
          'flex flex-col items-center gap-1 rounded-md border-2 border-dashed border-border-strong bg-surface px-4 py-5 text-sm text-muted',
          disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-primary',
        )}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void add(Array.from(e.dataTransfer.files));
        }}
      >
        <Paperclip className="size-4" />
        <span>
          <span className="font-medium text-primary">Add attachment</span> or drag and drop. Max file size: 20
          MB
        </span>
        <input
          id={inputId}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="sr-only"
          aria-label="Add attachment"
          disabled={disabled}
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = '';
            void add(list);
          }}
        />
      </label>
      {disabled ? (
        <p className="mt-1 text-xs text-muted" role="note">
          File storage is not set up on this server, so files can’t be attached yet.
        </p>
      ) : null}
      {uploading.length ? (
        <p className="mt-1 text-xs text-muted" role="status">
          Uploading {uploading.join(', ')}…
        </p>
      ) : null}
      {problems.length ? (
        <ul className="mt-1 space-y-0.5 text-xs text-danger" role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <ul className="mt-2 space-y-1 text-sm" aria-label="Attached files">
          {files.map((f) => (
            <li key={f.key} className="flex items-center gap-2">
              <Paperclip className="size-3.5 shrink-0 text-muted" />
              <button
                type="button"
                className="truncate text-left text-primary hover:underline"
                onClick={() => void download(f)}
                title={`Download ${f.name}`}
              >
                {f.name}
              </button>
              <span className="text-xs text-muted">{formatSize(f.size)}</span>
              <button
                hidden={locked}
                type="button"
                className="ml-auto rounded-sm p-0.5 text-muted hover:bg-surface-hover"
                aria-label={`Remove ${f.name}`}
                onClick={() => onChange(files.filter((x) => x.key !== f.key))}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
