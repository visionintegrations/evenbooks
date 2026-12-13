import type { Page, APIRequestContext } from '@playwright/test';

/** Signs up a throwaway user, builds a USD company and stores the web app session for the page. */
export async function newCompany(request: APIRequestContext, page: Page) {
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
  for (let i = 0; i < 60; i++) {
    const job = await ok(await request.get(`/api/organization/build/${jobId}`, { headers }), 'build status');
    if (job.is_completed) break;
    if (job.is_failed) throw new Error('organization build failed');
    await new Promise((r) => setTimeout(r, 2000));
  }
  const session = { mode: 'api', token: s.access_token, organizationId: s.organization_id, email };
  await page.addInitScript(
    (value) => localStorage.setItem('evenbooks.session', value),
    JSON.stringify(session),
  );
  return { headers };
}
