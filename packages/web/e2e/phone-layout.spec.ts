import { expect, test, type Page } from '@playwright/test';

/**
 * Phone layout (390px): the sidebar becomes a drawer and no page scrolls sideways. Runs on the sample-data
 * session, so it needs only the dev server (no engine). Set PHONE_SHOTS=<dir> to also save screenshots.
 */
test.use({ viewport: { width: Number(process.env.PHONE_W ?? 390), height: 844 }, hasTouch: true });

const demo = JSON.stringify({
  mode: 'demo',
  token: 'demo',
  organizationId: 'demo-org',
  email: 'alex.morgan@example.com',
});

async function signIn(page: Page) {
  await page.addInitScript((value) => localStorage.setItem('evenbooks.session', value), demo);
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function shot(page: Page, name: string) {
  const dir = process.env.PHONE_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

test('the sidebar is a drawer on a phone', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  const menu = page.getByRole('button', { name: 'Open menu' });
  await expect(menu).toBeVisible();
  // The top bar keeps the company switcher, search, + New and the account menu.
  await expect(page.getByTestId('company-name')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Search' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Your profile' })).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  // Escape closes it and focus goes back to the menu button.
  await menu.click();
  const drawer = page.getByRole('dialog', { name: 'Menu' });
  await expect(drawer.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await shot(page, 'drawer');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(menu).toBeFocused();

  // Focus stays inside while it is open.
  await menu.click();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  await page.keyboard.press('Escape');

  // A tap on the backdrop closes it.
  await menu.click();
  await expect(drawer).toBeVisible();
  await page.mouse.click((page.viewportSize()?.width ?? 390) - 5, 400);
  await expect(drawer).toHaveCount(0);
  await expect(menu).toBeFocused();

  // Navigating closes it.
  await menu.click();
  await drawer.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await expect(page).toHaveURL(/\/reports/);
  await expect(drawer).toHaveCount(0);
});

test('+ New and search open on a phone', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'New' }).click();
  const menu = page.getByRole('dialog', { name: 'Create new' });
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await shot(page, 'new-menu');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('combobox', { name: 'Search' })).toBeFocused();
});

const pages: [string, string][] = [
  ['home', '/'],
  ['customers', '/customers'],
  ['invoices', '/invoices'],
  ['invoice-form', '/invoices/new'],
  ['receive-payment', '/receive-payment'],
  ['expenses', '/expenses'],
  ['bill-form', '/bills/new'],
  ['profit-and-loss', '/reports/profit-and-loss'],
  ['chart-of-accounts', '/chart-of-accounts'],
];

for (const [name, url] of pages) {
  test(`no sideways scroll: ${name}`, async ({ page }) => {
    await signIn(page);
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main, #root').first()).toBeVisible();
    await shot(page, name);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}

test('no sideways scroll: bank register', async ({ page }) => {
  await signIn(page);
  await page.goto('/chart-of-accounts');
  await page.locator('a[href^="/register/"]').first().click();
  await page.waitForLoadState('networkidle');
  await shot(page, 'register');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test('no sideways scroll: sign-in', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: /sign in|log in/i }).first()).toBeVisible();
  await shot(page, 'login');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});
