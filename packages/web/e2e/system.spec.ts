import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * System admin slice 1: the engine is mocked with page.route. A 404 from the engine looks like any unknown
 * address; a 200 shows the status and the companies.
 */
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mockEngine(page: Page, systemStatus: number, delayMs = 0) {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      if (delayMs && new URL(route.request().url()).pathname.startsWith('/api/ob/system/'))
        await new Promise((r) => setTimeout(r, delayMs));
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/account')
        return json(route, {
          id: 7,
          first_name: 'Robin',
          last_name: 'Ash',
          email: 'robin.ash@example.test',
          verified: true,
        });
      if (path === '/api/organization/current')
        return json(route, {
          id: 1,
          organization_id: 'org-sys',
          is_ready: true,
          metadata: { name: 'Test Co' },
        });
      if (path === '/api/ob/system/companies')
        return systemStatus === 404
          ? json(route, { message: 'Not Found' }, 404)
          : json(route, {
              companies: [
                {
                  id: 1,
                  name: 'Birch Cafe',
                  created_at: '2026-11-01T10:00:00Z',
                  member_count: 3,
                  last_sign_in_at: null,
                  state: 'active',
                },
              ],
            });
      if (path === '/api/ob/system/status')
        return systemStatus === 404
          ? json(route, { message: 'Not Found' }, 404)
          : json(route, {
              version: '1.0.0',
              migrations: { state: 'up_to_date', applied_count: 5, pending_count: 0 },
              last_backup: { result: 'success', finished_at: '2020-01-01T00:00:00Z', size_bytes: 100 },
            });
      return json(route, {});
    },
  );
}

const signIn = (page: Page) =>
  page.addInitScript(() =>
    localStorage.setItem(
      'evenbooks.session',
      JSON.stringify({ mode: 'api', token: 't', organizationId: 'org-sys', email: 'robin.ash@example.test' }),
    ),
  );

test('System page shows companies and an out-of-date backup', async ({ page }) => {
  await mockEngine(page, 200);
  await signIn(page);
  await page.goto('/system');
  await expect(page.getByRole('heading', { name: 'System', level: 1 })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Companies' })).toContainText('Birch Cafe');
  await expect(page.getByText('Out of date')).toBeVisible();
});

test('System page looks like any unknown address when the engine says 404', async ({ page }) => {
  await mockEngine(page, 404, 800);
  await signIn(page);
  await page.goto('/system');
  // Until the engine answers, nothing page-specific shows.
  await page.waitForTimeout(300);
  await expect(page.getByRole('heading', { name: 'System' })).toHaveCount(0);
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await expect(page.getByText(/isn’t built yet/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'System status' })).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
});
