import type { APIRequestContext } from '@playwright/test';

/**
 * Reads mail the engine sent through Mailpit (an SMTP catcher). The engine never returns reset or invitation
 * tokens in a response, only by mail, so the "Get in" specs take the link from here.
 *
 * MAILPIT_URL is Mailpit's web/API address (CI: http://127.0.0.1:8025). Specs that need mail skip when it is unset.
 */
export const MAILPIT_URL = process.env.MAILPIT_URL?.replace(/\/$/, '');

interface MailpitSummary {
  ID: string;
  Created?: string;
}

/**
 * Waits for the newest message to `to` whose text has a link under `prefix` (default `/auth/`) and returns that
 * link's path and query (e.g. `/auth/reset_password/abc`), so the spec can open the same path on the web app's origin.
 * `after` ignores older messages (ISO time). Pass the `prefix` of the mail you expect: other auth mail (e.g. the
 * sign-up confirmation) is sent asynchronously and can arrive after `after`, so time alone does not pick the right one.
 */
export async function mailedAuthPath(
  request: APIRequestContext,
  to: string,
  {
    after,
    prefix = '/auth/',
    timeoutMs = 90_000,
  }: { after?: string; prefix?: string; timeoutMs?: number } = {},
): Promise<string> {
  if (!MAILPIT_URL) throw new Error('MAILPIT_URL is not set');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await request.get(`${MAILPIT_URL}/api/v1/search`, { params: { query: `to:"${to}"` } });
    if (res.ok()) {
      const { messages = [] } = (await res.json()) as { messages?: MailpitSummary[] };
      const fresh = messages.filter((m) => !after || !m.Created || m.Created >= after);
      for (const m of fresh) {
        const full = await request.get(`${MAILPIT_URL}/api/v1/message/${m.ID}`);
        if (!full.ok()) continue;
        const body = (await full.json()) as { Text?: string; HTML?: string };
        const text = `${body.Text ?? ''}\n${(body.HTML ?? '').replace(/&amp;/g, '&')}`;
        for (const link of text.matchAll(/https?:\/\/[^\s"'<>]+?(\/auth\/[^\s"'<>]+)/g)) {
          if (link[1]?.startsWith(prefix)) return link[1];
        }
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`no ${prefix} link mailed to ${to} within ${timeoutMs / 1000}s`);
}
