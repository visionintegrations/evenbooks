import { att } from '@/data/attachments';

/** Fetches an attachment (with the session's auth) and saves it under its original name. */
export async function downloadAttachment(key: string, name: string): Promise<void> {
  const blob = await att().download(key);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name || 'attachment';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
