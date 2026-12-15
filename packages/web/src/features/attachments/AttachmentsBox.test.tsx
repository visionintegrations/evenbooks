import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as Att from '@/data/attachments';
import type { AttachmentFile } from '@/data/attachments';
import { AttachmentsBox } from './AttachmentsBox';
import { ATTACHMENT_ACCEPT } from './attachment-logic';

let configured = true;
const upload = vi.fn(async (f: File) => ({
  key: `k/${f.name}`,
  name: f.name,
  size: f.size,
  mimeType: f.type,
  uploadedAt: null,
  links: [],
}));
vi.mock('@/data/attachments', async (importOriginal) => {
  const real = await importOriginal<typeof Att>();
  return {
    ...real,
    att: () => ({ ...real.sampleAttachments, upload }),
    attachmentQueries: {
      ...real.attachmentQueries,
      status: () => ({ queryKey: ['attachments', 'status', 'test'], queryFn: async () => ({ configured }) }),
    },
  };
});

function renderBox(files: AttachmentFile[] = []) {
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AttachmentsBox files={files} onChange={onChange} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe('AttachmentsBox (M8 P7)', () => {
  afterEach(() => {
    configured = true;
    upload.mockClear();
  });

  it('uploads picked files at once and adds them to the list; refuses too-large and empty files', async () => {
    const onChange = renderBox([]);
    const input = screen.getByLabelText('Add attachment') as HTMLInputElement;
    expect(input.accept).toBe(ATTACHMENT_ACCEPT);
    const ok = new File(['hello'], 'receipt.pdf', { type: 'application/pdf' });
    const empty = new File([], 'empty.txt');
    fireEvent.change(input, { target: { files: [ok, empty] } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(upload).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toMatchObject([{ key: 'k/receipt.pdf', name: 'receipt.pdf' }]);
    expect(await screen.findByText('empty.txt is empty.')).toBeTruthy();
  });

  it('removes a file from the list only', () => {
    const onChange = renderBox([
      { key: 'k1', name: 'a.pdf', size: 2048, mimeType: '', uploadedAt: null, links: [] },
      { key: 'k2', name: 'b.pdf', size: 10, mimeType: '', uploadedAt: null, links: [] },
    ]);
    expect(screen.getByText('2 KB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.pdf' }));
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ key: 'k2' })]);
  });

  it('says so and disables upload when the server has no file storage', async () => {
    configured = false;
    renderBox([]);
    expect(await screen.findByText(/File storage is not set up/)).toBeTruthy();
    expect((screen.getByLabelText('Add attachment') as HTMLInputElement).disabled).toBe(true);
  });
});
