import type { Page, APIRequestContext } from '@playwright/test';
import { createHmac } from 'node:crypto';

/**
 * Signs up a throwaway user, builds a USD company and stores the web app session for the page.
 * `once: true` seeds the session only on the first page load of the tab, so a spec can sign out and back in.
 */
export async function newCompany(request: APIRequestContext, page: Page, opts: { once?: boolean } = {}) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const email = `web-e2e.${tag}@example.com`;
  const password = `Pw-${tag}-x9`;
  const ok = async (res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) => {
    if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await ok(
    await request.post('/api/auth/signup', {
      data: { first_name: 'Web', last_name: 'Tester', email, password },
    }),
    'signup',
  );
  const s = await ok(await request.post('/api/auth/signin', { data: { email, password } }), 'signin');
  const headers = { authorization: `Bearer ${s.access_token}`, 'organization-id': s.organization_id };
  const build = await ok(
    await request.post('/api/organization/build', {
      headers,
      data: {
        name: 'Evenbooks Web Test Co',
        location: 'US',
        base_currency: 'USD',
        timezone: 'America/New_York',
        fiscal_year: 'january',
        language: 'en',
      },
    }),
    'organization/build',
  );
  const jobId = build.data.job_id ?? build.data.jobId;
  // A busy shared stack can take minutes to build a company and may answer 5xx while it restarts: keep polling.
  let built = false;
  for (let i = 0; i < 150 && !built; i++) {
    const res = await request.get(`/api/organization/build/${jobId}`, { headers });
    if (res.ok()) {
      const job = await res.json();
      if (job.is_failed) throw new Error('organization build failed');
      built = Boolean(job.is_completed);
    } else if (res.status() < 500) {
      throw new Error(`build status failed: ${res.status()} ${await res.text()}`);
    }
    if (!built) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!built) throw new Error('organization build did not finish in 5 minutes');
  const session = {
    mode: 'api',
    token: s.access_token,
    organizationId: s.organization_id,
    userId: s.user_id,
    email,
  };
  await page.addInitScript(
    ([value, once]) => {
      if (once && sessionStorage.getItem('e2e.seeded')) return;
      localStorage.setItem('evenbooks.session', value);
      if (once) sessionStorage.setItem('e2e.seeded', '1');
    },
    [JSON.stringify(session), opts.once ? '1' : ''] as const,
  );
  return { headers, email, password };
}

/**
 * RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from a base32 secret, with Node `crypto` only (M8b two-step e2e).
 * The engine refuses a code from a time step it already accepted (replay protection), so `freshTotp` waits for
 * a step newer than any used before.
 */
export function totp(secret: string, step = Math.floor(Date.now() / 30_000)): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/[\s=]/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error(`not base32: ${ch}`);
    bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return value.toString().padStart(6, '0');
}

export async function freshTotp(secret: string, used: Set<number>): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  while (used.has(step) || [...used].some((u) => u > step)) {
    await new Promise((r) => setTimeout(r, 1000));
    step = Math.floor(Date.now() / 30_000);
  }
  used.add(step);
  return totp(secret, step);
}
