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

/** Everything the open dialog holds can be reached: fields and buttons scroll into view and stay inside the width. */
async function expectDialogReachable(page: Page, dialog: ReturnType<Page['getByRole']>) {
  const vp = page.viewportSize()!;
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 0.5);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 0.5);
  // No sideways scrolling inside the dialog either.
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const controls = dialog.locator('input:visible, select:visible, textarea:visible, button:visible');
  const n = await controls.count();
  for (let i = 0; i < n; i++) {
    const c = controls.nth(i);
    await c.scrollIntoViewIfNeeded();
    const b = (await c.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 0.5);
    expect(b.y).toBeGreaterThanOrEqual(-0.5);
    expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 0.5);
  }
  // The last control in the dialog is the submit/next button: it can be tapped.
  await controls.last().scrollIntoViewIfNeeded();
  await expect(controls.last()).toBeVisible();
}

async function expectInViewport(page: Page, locator: ReturnType<Page['locator']>) {
  const vp = page.viewportSize()!;
  const b = (await locator.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 0.5);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 0.5);
}

for (const height of [844, 450]) {
  test.describe(`at height ${height}`, () => {
    test.use({ viewport: { width: Number(process.env.PHONE_W ?? 390), height } });

    test('the settings menu fits the screen and scrolls', async ({ page }) => {
      await signIn(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Settings' }).click();
      const menu = page.getByRole('dialog', { name: 'Settings menu' });
      await expect(menu).toBeVisible();
      await expectInViewport(page, menu);
      await shot(page, `gear-${height}`);
      // Last link is reachable by scrolling the menu, and 40px tall.
      const last = menu.getByRole('link', { name: 'Your account' });
      await last.scrollIntoViewIfNeeded();
      await expectInViewport(page, last);
      expect((await last.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      await last.click();
      await expect(page).toHaveURL(/\/account\/profile/);
      await expect(menu).toHaveCount(0);
    });

    test('account menu fits and lists notifications', async ({ page }) => {
      await signIn(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Your profile' }).click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: 'Help' })).toBeVisible();
      await expect(menu.getByText(/^Notifications \(\d+\)$/)).toBeAttached();
      await expectInViewport(page, menu);
      await shot(page, `account-${height}`);
      await menu.getByText(/^Notifications \(\d+\)$/).scrollIntoViewIfNeeded();
      await menu.getByRole('menuitem', { name: 'Sign out' }).scrollIntoViewIfNeeded();
      await expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeInViewport();
    });

    test('company switcher list fits', async ({ page }) => {
      await signIn(page);
      await page.goto('/');
      await page.getByRole('button', { name: /Switch company/ }).click();
      const list = page.getByRole('menu');
      await expect(list).toBeVisible();
      await expectInViewport(page, list);
      await shot(page, `company-switcher-${height}`);
    });

    test('search takeover opens and Escape closes it', async ({ page }) => {
      await signIn(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Search' }).click();
      const box = page.getByRole('combobox', { name: 'Search' });
      await box.fill('a');
      await shot(page, `search-${height}`);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await page.keyboard.press('Escape');
      await expect(box).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Search' })).toBeVisible();
    });

    test('new account dialog is reachable', async ({ page }) => {
      await signIn(page);
      await page.goto('/chart-of-accounts');
      await page.getByRole('button', { name: 'New account' }).click();
      const dialog = page.getByRole('dialog', { name: 'New account' });
      await expect(dialog).toBeVisible();
      await shot(page, `account-form-${height}`);
      await expectDialogReachable(page, dialog);
    });

    test('upload wizard is reachable', async ({ page }) => {
      await signIn(page);
      await page.goto('/banking');
      const upload = page.getByRole('button', { name: /Upload from file/ }).first();
      await upload.click();
      const dialog = page.getByRole('dialog', { name: 'Upload transactions from a file' });
      await expect(dialog).toBeVisible();
      await shot(page, `upload-wizard-${height}`);
      await expectDialogReachable(page, dialog);
    });

    test('a date picker opens inside the screen', async ({ page }) => {
      await signIn(page);
      await page.goto('/invoices/new');
      const date = page.getByLabel(/Invoice date/i).first();
      await date.scrollIntoViewIfNeeded();
      await date.click();
      await page.waitForTimeout(300);
      await shot(page, `datepicker-${height}`);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  });
}

test('pay bills: each bill shows its balance, credit and payment box beside the checkbox', async ({
  page,
}) => {
  await signIn(page);
  // The sample company has no open bills: enter one, then reach Pay bills without a reload (the sample data lives in memory).
  await page.goto('/bills/new');
  const vendor = page.getByRole('combobox', { name: 'Vendor' });
  await vendor.click();
  await vendor.fill('Lakeside');
  await page.getByRole('option', { name: 'Lakeside Linen Supply' }).click();
  await page.locator('#bill-no').fill('PH-1');
  const category = page.getByRole('combobox', { name: 'Category, line 1' });
  await category.click();
  await category.fill('Rent');
  await page.locator('[role=option]').first().click();
  await page.getByLabel('Amount, line 1').fill('120');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await page.getByRole('button', { name: 'Pay bills' }).click();
  await expect(page).toHaveURL(/\/pay-bills/);
  const table = page.getByRole('table', { name: 'Open bills' });
  const tick = table.getByRole('checkbox', { name: /^Pay bill / });
  await expect(tick).toBeVisible();
  await shot(page, 'pay-bills-phone');
  const row = table.locator('tbody tr').first();
  const pay = row.getByRole('textbox', { name: /^Payment for bill/ });
  for (const loc of [tick, pay, row.getByRole('cell').filter({ hasText: '120.00' }).first()]) {
    await loc.scrollIntoViewIfNeeded();
    await expectInViewport(page, loc);
  }
  // Ticking fills the payment box without any sideways scrolling.
  await tick.click();
  await expect(pay).not.toHaveValue('');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(
    await page.evaluate(() => document.querySelector('table')!.parentElement!.scrollWidth),
  ).toBeLessThanOrEqual(
    await page.evaluate(() => document.querySelector('table')!.parentElement!.clientWidth),
  );
  await expectInViewport(page, page.getByRole('button', { name: 'Save and close' }));
});

test('bank feed: the opened row editor is fully visible, Categorize, Find match and transfer', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/banking');
  await page.getByRole('button', { name: 'View' }).first().click();
  const editor = page.getByRole('group', { name: 'How to record this bank line' });
  await expect(editor).toBeVisible();
  // Scroll the table sideways first: the editor must stay pinned to the screen, not move with the columns.
  const scrolled = await editor.evaluate((node) => {
    const box = node.closest('table')!.parentElement!;
    box.scrollLeft = box.scrollWidth;
    return box.scrollLeft;
  });
  expect(scrolled).toBeGreaterThan(0);
  const pinned = (await editor.boundingBox())!;
  expect(pinned.x).toBeGreaterThanOrEqual(-0.5);
  expect(pinned.x + pinned.width).toBeLessThanOrEqual(page.viewportSize()!.width + 0.5);
  const vp = page.viewportSize()!;
  const inside = async (loc: ReturnType<Page['locator']>) => {
    await loc.scrollIntoViewIfNeeded();
    const b = (await loc.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 0.5);
  };
  await inside(editor);
  for (const label of ['Category', 'Memo']) await inside(page.locator('label', { hasText: label }).first());
  await inside(page.getByRole('button', { name: 'Add', exact: true }).last());
  await shot(page, 'bank-editor-categorize');
  await page.getByRole('radio', { name: 'Find match' }).check();
  await expect(page.getByText(/Records found|No records match/)).toBeVisible();
  await inside(page.getByText(/Records found|No records match/));
  await inside(page.getByRole('button', { name: 'Match', exact: true }));
  await shot(page, 'bank-editor-match');
  await page.getByRole('radio', { name: 'Record as transfer' }).check();
  await inside(page.getByText('Record as transfer').first());
  await inside(page.getByRole('button', { name: 'Transfer' }));
  await shot(page, 'bank-editor-transfer');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});
