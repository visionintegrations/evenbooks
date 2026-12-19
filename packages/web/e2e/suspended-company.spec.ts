import { expect, test, type Page } from '@playwright/test';

/**
 * A suspended company: one plain page, no sidebar, no sideways scroll, and Sign out works. Every engine call is
 * mocked (the engine answers 403 COMPANY_SUSPENDED), so only the dev server is needed. Set SUSPENDED_SHOTS=<dir>
 * to also save screenshots.
 */
const session = JSON.stringify({
  mode: 'api',
  token: 'tok',
  organizationId: 'org-a',
  email: 'owner@example.test',
});

async function mock(page: Page, others: boolean) {
  await page.addInitScript((value) => localStorage.setItem('evenbooks.session', value), session);
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/workspaces') {
        const ws = (id: string, name: string) => ({
          organization_id: id,
          is_ready: true,
          is_active: true,
          metadata: { name, base_currency: 'USD' },
        });
        return route.fulfill({
          json: others
            ? [ws('org-a', 'Alder Street Bakery'), ws('org-b', 'Birch Lane Books')]
            : [ws('org-a', 'Alder Street Bakery')],
        });
      }
      return route.fulfill({
        status: 403,
        json: { errors: [{ type: 'COMPANY_SUSPENDED', message: 'This company is suspended.' }] },
      });
    },
  );
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const [name, width] of [
  ['phone', 390],
  ['desktop', 1440],
] as const) {
  test(`suspended company page at ${name} width`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mock(page, true);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'This company is suspended' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Your other companies' })).toContainText('Birch Lane Books');
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.getByText('Home', { exact: true })).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const dir = process.env.SUSPENDED_SHOTS;
    if (dir) await page.screenshot({ path: `${dir}/suspended-${name}.png` });
  });
}

test('suspended company page: sign out leaves for the sign-in page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page, false);
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'This company is suspended' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Your other companies' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await page.evaluate(() => localStorage.getItem('evenbooks.session'))).toBeNull();
});
