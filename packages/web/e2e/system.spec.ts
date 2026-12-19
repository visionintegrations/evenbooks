import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * System admin: the engine is mocked with page.route. A 404 from the engine looks like any unknown address;
 * a 200 shows the status, the companies, and the switches, feedback and mail sections.
 */
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mockEngine(page: Page, systemStatus: number, delayMs = 0) {
  let creationState = 'open';
  let resent = false;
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
                  suspension: null,
                  held_events: { waiting: 0, failed: 0 },
                },
              ],
            });
      if (path === '/api/ob/system/company-creation' && route.request().method() === 'PUT') {
        creationState = 'closed';
        return json(route, {
          state: 'closed',
          setting: 'closed',
          forced_by_env: false,
          has_exceptions: false,
        });
      }
      if (path === '/api/ob/system/company-creation')
        return json(route, {
          state: creationState,
          setting: creationState,
          forced_by_env: false,
          has_exceptions: false,
        });
      if (path === '/api/ob/system/app-name')
        return json(route, { name: 'Birch Books', is_default: false, default_name: 'Evenbooks' });
      if (path === '/api/ob/system/companies/1/suspend')
        return json(route, { errors: [{ statusCode: 409, type: 'SUSPEND_DISABLED', message: 'off' }] }, 409);
      if (path === '/api/ob/system/feedback/4/resend') {
        resent = true;
        return json(route, { id: 4, state: 'pending', queued: true });
      }
      if (path === '/api/ob/system/feedback')
        return json(route, {
          sending_configured: true,
          page: 1,
          page_size: 25,
          total: 1,
          feedback: [
            {
              id: 4,
              kind: 'problem',
              message: 'The total looks wrong',
              page: '/invoices',
              app_version: '1.0.0',
              company_id: 1,
              user_id: 7,
              state: resent ? 'pending' : 'failed',
              attempts: 5,
              last_error: 'github_401',
              issue_number: null,
              reference: 'ref-4',
              can_resend: true,
              created_at: '2026-12-01T10:00:00Z',
              updated_at: '2026-12-01T10:00:00Z',
              sent_at: null,
            },
          ],
        });
      if (path === '/api/ob/system/mail/test')
        return json(route, { errors: [{ statusCode: 422, type: 'MAIL_TLS_FAILED', message: 'x' }] }, 422);
      if (path === '/api/ob/system/mail')
        return json(route, {
          configured: true,
          host: 'smtp.example.test',
          port: 587,
          secure: false,
          from_domain: 'example.test',
          failures: [],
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
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Birch Books');
  await expect(page.getByText('The default is Evenbooks.')).toBeVisible();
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

test('System page: close company creation, resend feedback, test mail, suspend refused', async ({ page }) => {
  await mockEngine(page, 200);
  await signIn(page);
  await page.goto('/system');
  await expect(page.getByRole('heading', { name: 'Company creation' })).toBeVisible();

  await page.getByRole('button', { name: 'Close company creation' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Reason/).fill('Pausing sign-ups');
  await dialog.getByRole('button', { name: 'Close company creation' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open company creation' })).toBeVisible();

  await page.getByRole('button', { name: 'Resend feedback 4' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Resend' }).click();
  await expect(page.getByRole('table', { name: 'Feedback' })).toContainText('Waiting to send');

  await page.getByRole('button', { name: 'Send a test message to me' }).click();
  await expect(page.getByRole('alert')).toContainText('Check MAIL_SECURE and the port');

  await page.getByRole('button', { name: 'Suspend Birch Cafe' }).click();
  const suspend = page.getByRole('dialog');
  await suspend.getByLabel(/Reason/).fill('Unpaid');
  await suspend.getByLabel(/company name/).fill('Birch Cafe');
  await suspend.getByRole('button', { name: 'Suspend company' }).click();
  await expect(suspend).toContainText('turned off in the server settings');
  await suspend.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Suspend Birch Cafe' })).toBeDisabled();
});
