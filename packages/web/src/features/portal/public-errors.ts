import { ApiError, errorMessage } from '@/lib/api/errors';

/** What to tell the customer for a failed load or response on a public page. */
export function publicErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'This link is not valid. It may have been replaced or turned off.';
    if (err.status === 410) return 'This link has expired. Ask the sender for a new one.';
    if (err.status === 429) return 'Too many attempts. Wait a minute and try again.';
  }
  return errorMessage(err);
}
