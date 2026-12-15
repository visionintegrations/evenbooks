import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * G37 Google sign-in (design/m8-g36-g37-passkeys-google.md §3.1, §3.4). Google itself is never contacted: the
 * engine's answers are mocked with page.route, and the engine's redirect back is simulated by opening
 * `/auth/google/callback#...` the way `GET /api/auth/google/callback` sends the browser there.
 */

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** Mocks every engine call this flow makes; anything else gets an empty answer so the app shell can load. */
async function mockEngine(page: Page, { google }: { google: boolean }) {
  const accountAuth: string[] = [];
  // Match on the path: a glob like **/api/** would also catch the dev server's /src/lib/api/*.ts modules.
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/meta') return json(route, { signup_disabled: false, google_enabled: google });
      if (path === '/api/auth/account') {
        accountAuth.push(route.request().headers()['authorization'] ?? '');
        return json(route, {
          id: 7,
          first_name: 'Robin',
          last_name: 'Ash',
          email: 'robin.ash@example.test',
          verified: true,
        });
      }
      if (path === '/api/organization/current') {
        return json(route, {
          id: 1,
          organization_id: 'org-g37',
          is_ready: true,
          metadata: { name: 'Test Co' },
        });
      }
      return json(route, {});
    },
  );
  return accountAuth;
}

/** What "Sign in with Google" records in this tab before leaving for the engine. */
async function startedHere(page: Page) {
  await page.goto('/login');
  await page.evaluate(() =>
    sessionStorage.setItem(
      'evenbooks.google-signin',
      JSON.stringify({ id: '0123456789abcdef0123456789abcdef', at: Date.now() }),
    ),
  );
}

const storedSession = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('evenbooks.session') ?? 'null'));

test('the Google button is hidden when the engine has Google off', async ({ page }) => {
  await mockEngine(page, { google: false });
  const meta = page.waitForResponse('**/api/auth/meta');
  await page.goto('/login');
  await meta;
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in with Google' })).toHaveCount(0);
});

test('Sign in with Google: the engine round trip lands signed in with the token gone from the address bar', async ({
  page,
}) => {
  const accountAuth = await mockEngine(page, { google: true });
  // The engine's start route would 302 to Google and back; answer as if that round trip already happened.
  await page.route('**/api/auth/google', (route) =>
    route.fulfill({
      status: 302,
      headers: {
        location: '/auth/google/callback#token=jwt-g37&user_id=7&tenant_id=3&organization_id=org-g37',
      },
    }),
  );
  await page.goto('/login');
  const button = page.getByRole('link', { name: 'Sign in with Google' });
  await expect(button).toHaveAttribute('href', '/api/auth/google');
  await button.click();

  await expect(page).toHaveURL(/\/dashboard$/);
  expect(page.url()).not.toContain('jwt-g37');
  expect(await storedSession(page)).toMatchObject({
    mode: 'api',
    token: 'jwt-g37',
    organizationId: 'org-g37',
    email: 'robin.ash@example.test',
  });
  expect(accountAuth[0]).toBe('Bearer jwt-g37');
  // The callback entry was replaced: going back never reopens it with the token.
  await page.goBack();
  expect(page.url()).not.toContain('jwt-g37');
  expect(page.url()).not.toContain('/auth/google/callback');
});

test('a Google sign-in that needs a second step continues on the code page', async ({ page }) => {
  await mockEngine(page, { google: true });
  await startedHere(page);
  await page.goto(
    '/auth/google/callback#challenge_token=ch-g37&purpose=verify&expires_in=300&methods=totp%2Crecovery_code&default_method=totp',
  );
  await expect(page).toHaveURL(/\/login\/verify$/);
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  expect(page.url()).not.toContain('ch-g37');
  expect(await storedSession(page)).toBeNull();
});

test('a cancelled or failed Google sign-in comes back to sign-in with a plain message', async ({ page }) => {
  await mockEngine(page, { google: true });
  await page.goto('/auth/google/callback?error=access_denied');
  await expect(page).toHaveURL(/\/login\?error=access_denied$/);
  await expect(page.getByRole('alert')).toHaveText('Google sign-in was cancelled.');

  // The engine's failure redirect (GOOGLE_AUTH_FAILURE_REDIRECT_URL) lands on /login?error= directly.
  await page.goto('/login?error=account_inactive');
  await expect(page.getByRole('alert')).toHaveText('This account is turned off. Ask your company admin.');

  await page.goto('/auth/google/callback');
  await expect(page.getByRole('alert')).toHaveText(
    'Google sign-in did not work. Try again or use your password.',
  );
  expect(await storedSession(page)).toBeNull();
});

test('a callback this tab did not start keeps nothing and asks to start again', async ({ page }) => {
  await mockEngine(page, { google: true });
  await page.goto('/auth/google/callback#token=jwt-other&organization_id=org-g37');
  await expect(page).toHaveURL(/\/login\?error=google_signin_not_started$/);
  await expect(page.getByRole('alert')).toHaveText('Sign-in could not be completed. Start again.');
  expect(await storedSession(page)).toBeNull();
});
