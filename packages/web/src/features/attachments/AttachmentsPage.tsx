import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { att, ATTACHMENT_KEYS, attachmentQueries, type AttachmentFile } from '@/data/attachments';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, localDateOf } from '@/lib/dates';
import { useWriteLock } from '@/lib/write-lock';
import {
  ATTACHMENT_ACCEPT,
  filterAttachments,
  formatSize,
  linkHref,
  linkText,
  uploadErrorMessage,
  uploadProblem,
  type AttachmentShow,
} from './attachment-logic';
import { downloadAttachment } from './download';
import { InternalLink } from './InternalLink';

/** Gear > Attachments (spec 1.2): every uploaded file, what it is attached to, download, delete, upload. */
export function AttachmentsPage() {
  const locked = useWriteLock();
  const files = useQuery(attachmentQueries.list());
  const status = useQuery(attachmentQueries.status());
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<AttachmentShow>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(
    () => filterAttachments(files.data ?? [], { search, show }),
    [files.data, search, show],
  );
  const noStorage = status.data?.configured === false;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ATTACHMENT_KEYS.all });

  const upload = async (picked: File[]) => {
    setError(null);
    setBusy(true);
    const errs: string[] = [];
    let added = 0;
    for (const f of picked) {
      const p = uploadProblem(f);
      if (p) {
        errs.push(p);
        continue;
      }
      try {
        await att().upload(f);
        added += 1;
      } catch (err) {
        errs.push(uploadErrorMessage(err, f.name));
      }
    }
    setBusy(false);
    if (errs.length) setError(errs.join(' '));
    if (added) toast(`${added} ${added === 1 ? 'file' : 'files'} uploaded.`);
    await refresh();
  };

  const remove = async (f: AttachmentFile) => {
    const where = f.links.length ? ` It is attached to ${f.links.map(linkText).join(', ')}.` : '';
    if (!window.confirm(`Delete ${f.name}?${where} This can’t be undone.`)) return;
    setError(null);
    try {
      await att().remove(f.key);
      toast(`${f.name} deleted.`);
    } catch (err) {
      setError(`Couldn’t delete ${f.name}: ${errorMessage(err)}`);
    } finally {
      await refresh();
    }
  };

  const download = async (f: AttachmentFile) => {
    try {
      await downloadAttachment(f.key, f.name);
    } catch (err) {
      setError(`Couldn’t download ${f.name}: ${errorMessage(err)}`);
    }
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Attachments {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <Button variant="primary" disabled={busy || noStorage} onClick={() => input.current?.click()}>
          {busy ? 'Uploading…' : 'Upload files'}
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="sr-only"
          aria-label="Upload files"
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (list.length) void upload(list);
          }}
        />
      </div>
      {noStorage ? (
        <p className="mt-2 text-sm text-muted" role="note">
          File storage is not set up on this server. Ask your administrator to configure it before uploading.
        </p>
      ) : null}

      {files.isError ? (
        <LoadError className="mt-6" error={files.error} onRetry={() => void files.refetch()} />
      ) : files.isPending ? (
        <Loading label="Loading attachments…" />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search attachments</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by file name or record"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <Select
              aria-label="Show"
              className="w-40"
              value={show}
              onChange={(e) => setShow(e.target.value as AttachmentShow)}
            >
              <option value="all">All files</option>
              <option value="linked">Attached</option>
              <option value="unlinked">Not attached</option>
            </Select>
          </div>
          <div className="mt-3 max-w-xl">
            <FormAlert>{error}</FormAlert>
          </div>
          <div className="mt-3 relative overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full min-w-[800px] border-collapse text-sm" aria-label="Attachments">
              <thead>
                <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="h-9 px-3">File name</th>
                  <th className="px-3">Attached to</th>
                  <th className="px-3 text-right">Size</th>
                  <th className="px-3">Uploaded</th>
                  <th className="w-40 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-muted">
                      {files.data?.length ? 'No files match this view.' : 'No files uploaded yet.'}
                    </td>
                  </tr>
                ) : (
                  rows.map((f) => (
                    <tr key={f.key} className="border-b border-border last:border-b-0">
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          className="text-left text-primary hover:underline"
                          onClick={() => void download(f)}
                        >
                          {f.name}
                        </button>
                      </td>
                      <td className="px-3 py-2">
                        {f.links.length ? (
                          <ul>
                            {f.links.map((l) => {
                              const href = linkHref(l);
                              return (
                                <li key={`${l.modelRef}:${l.modelId}`}>
                                  {href ? (
                                    <InternalLink href={href} className="text-primary hover:underline">
                                      {linkText(l)}
                                    </InternalLink>
                                  ) : (
                                    linkText(l)
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <span className="text-muted">Not attached</span>
                        )}
                      </td>
                      <td className="num px-3 text-right">{formatSize(f.size)}</td>
                      <td className="px-3">{f.uploadedAt ? formatDate(localDateOf(f.uploadedAt)) : ''}</td>
                      <td className="px-3 text-right">
                        <button
                          type="button"
                          className="text-sm font-medium text-primary hover:underline"
                          onClick={() => void download(f)}
                          aria-label={`Download ${f.name}`}
                        >
                          Download
                        </button>
                        <button
                          hidden={locked}
                          type="button"
                          className="ml-3 text-sm font-medium text-danger hover:underline"
                          onClick={() => void remove(f)}
                          aria-label={`Delete ${f.name}`}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
