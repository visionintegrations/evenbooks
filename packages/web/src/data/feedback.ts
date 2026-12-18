/**
 * Beta feedback (docs/evenbooks/FEEDBACK.md). The server opens the GitHub issue; the browser only posts the text,
 * the page route and the app version. `status` says whether the server has the feature on.
 */
import { version } from '../../package.json';
import { request } from './engine/http';

export type FeedbackKind = 'problem' | 'idea';

export const APP_VERSION: string = version;

export async function feedbackEnabled(): Promise<boolean> {
  const res = await request<{ enabled?: boolean }>('GET', '/api/ob/feedback/status');
  return res.enabled === true;
}

export async function sendFeedback(input: {
  kind: FeedbackKind;
  message: string;
  page: string;
}): Promise<void> {
  await request('POST', '/api/ob/feedback', {
    body: { kind: input.kind, message: input.message, page: input.page, appVersion: APP_VERSION },
  });
}
