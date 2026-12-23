import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Accepting an invitation with a login that already exists. The engine's answers are mocked with page.route:
 * sign in from the invitation, come back to it, join, and land in the joined company.
 */

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const EMAIL = 'sam.reed@example.test';

async function mockEngine(page: Page) {
  const joins: string[] = [];
  // Match on the path: a glob like **/api/** would also catch the dev server's /src/lib/api/*.ts modules.
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/invite/check/inv-1') {
        return json(route, {
          invite_token: { email: EMAIL, token: 'inv-1' },
          org_name: 'Willow Creek Pottery',
          requires_signin: true,
          accept_mode: 'join',
        });
      }
      if (path === '/api/invite/join/inv-1') {
        joins.push(route.request().headers()['authorization'] ?? '');
        return json(route, { organization_id: 'org-joined' });
      }
      if (path === '/api/auth/meta') return json(route, { signup_disabled: false });
      if (path === '/api/auth/signin') {
        return json(route, { access_token: 'tok-e2e', organization_id: 'org-own', user_id: 7 });
      }
      if (path === '/api/auth/account') {
        return json(route, { id: 7, email: EMAIL, verified: true });
      }
      if (path === '/api/organization/current') {
        return json(route, { id: 1, organization_id: 'org-own', is_ready: true, metadata: { name: 'Own' } });
      }
      return json(route, {});
    },
  );
  return joins;
}

test('an existing login signs in from the invitation, joins and opens the company', async ({ page }) => {
  const joins = await mockEngine(page);
  await page.goto('/auth/invite/inv-1/accept');
  await page.getByRole('button', { name: 'Sign in to join Willow Creek Pottery' }).click();
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill('join-password-1');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await expect(page).toHaveURL(/\/auth\/invite\/inv-1\/accept$/);
  await page.getByRole('button', { name: 'Join Willow Creek Pottery' }).click();

  await expect(page).toHaveURL(/\/dashboard$/);
  expect(joins).toEqual(['Bearer tok-e2e']);
  const session = await page.evaluate(() => JSON.parse(localStorage.getItem('evenbooks.session') ?? 'null'));
  expect(session).toMatchObject({ organizationId: 'org-joined', email: EMAIL });
});
