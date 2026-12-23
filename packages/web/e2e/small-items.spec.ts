import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { EXPORT_LISTS, EXPORT_TRANSACTIONS } from '../src/features/export/export-targets';
import { newCompany } from './session';

/**
 * M8 P9a (design/m8-p9-small-items.md "P9a tests") against a live engine, one company for all steps: classes and
 * locations from the Gear, the Audit Log report, list export, Sales Overview, All lists, Feedback, Privacy and the
 * menu clean-up.
 */
test.setTimeout(600_000);

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function gear(page: Page, item: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings menu' }).getByRole('link', { name: item }).click();
}

test('P9a: classes and locations, audit log, export, overview and the cleaned-up menus', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);

  // Seed: class tracking on, one customer, one item and an invoice due in ten days.
  const settings = await request.put('/api/ob/dimensions/settings', {
    headers,
    data: { trackClasses: true, trackLocations: false, classAssignment: 'per_line' },
  });
  expect(settings.ok()).toBe(true);
  const raw = await (await request.get('/api/accounts', { headers })).json();
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  const item = await (
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Window cleaning',
        type: 'service',
        sellable: true,
        sell_price: 250,
        sell_account_id: income.id,
      },
    })
  ).json();
  const customer = await (
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Birchwood Dental', currency_code: 'USD' },
    })
  ).json();
  const due = new Date();
  due.setDate(due.getDate() + 10);
  const invoice = await request.post('/api/sale-invoices', {
    headers,
    data: {
      customer_id: customer.id ?? customer.data?.id,
      invoice_date: iso(new Date()),
      due_date: iso(due),
      delivered: true,
      entries: [{ index: 1, item_id: item.id ?? item.data?.id, rate: 250, quantity: 1 }],
    },
  });
  expect(invoice.ok()).toBe(true);

  await page.goto('/dashboard');
  await expect(page.getByTestId('company-name')).toHaveText('Evenbooks Web Test Co');

  await test.step('menus no longer offer the entries ruled out for 1.0', async () => {
    const nav = page.getByRole('navigation').first();
    for (const gone of ['Bookmarks', 'All apps', 'Receipts', 'My accountant'])
      await expect(nav.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
  });

  await test.step('classes: add, rename, make inactive and active again', async () => {
    await gear(page, 'Classes and locations');
    await expect(page).toHaveURL(/\/classes$/);
    await page.getByRole('button', { name: 'New class' }).click();
    await page.getByLabel('Name', { exact: true }).fill('North');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('table', { name: 'Classes' }).getByText('North')).toBeVisible();
    await page.getByRole('button', { name: 'New class' }).click();
    await page.getByLabel('Name', { exact: true }).fill('South');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Edit South' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Coast');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('table', { name: 'Classes' }).getByText('Coast')).toBeVisible();

    await page.getByRole('button', { name: 'Make inactive: North' }).click();
    await expect(page.getByRole('table', { name: 'Classes' }).getByText('North')).toHaveCount(0);
    // Transaction pickers read the active list.
    const active = await (await request.get('/api/ob/classes', { headers })).json();
    expect(active.map((c: { name: string }) => c.name)).toEqual(['Coast']);

    await page.getByRole('checkbox', { name: 'Show inactive' }).click();
    await expect(page.getByRole('table', { name: 'Classes' }).getByText('North')).toBeVisible();
    await page.getByRole('button', { name: 'Make active: North' }).click();
    await expect(page.getByRole('button', { name: 'Make inactive: North' })).toBeVisible();

    // Locations are off for this company: the tab explains how to turn them on.
    await page.getByRole('link', { name: 'Locations' }).click();
    await expect(page.getByTestId('tracking-off')).toBeVisible();
  });

  await test.step('audit log shows the invoice', async () => {
    await gear(page, 'Audit log');
    await expect(page).toHaveURL(/\/reports\/audit-log$/);
    const table = page.getByRole('table', { name: 'Audit log' });
    await expect(
      table
        .locator('tbody')
        .getByRole('row')
        .filter({ hasText: /created/i })
        .first(),
    ).toBeVisible();
    await expect(table.locator('tbody').getByText('Web Tester').first()).toBeVisible();
    const options = await page.getByLabel('Event type').locator('option').allTextContents();
    expect(options.length).toBeGreaterThan(1);
  });

  await test.step('export data downloads CSV and Excel', async () => {
    await gear(page, 'Export data');
    await expect(page).toHaveURL(/\/export$/);
    const [csv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export Customers as CSV' }).click(),
    ]);
    expect(csv.suggestedFilename()).toMatch(/^customers-\d{4}-\d{2}-\d{2}\.csv$/);
    const text = await readFile((await csv.path())!, 'utf8');
    expect(text.split(/\r?\n/)[0]).toMatch(/name/i);
    expect(text).toContain('Birchwood Dental');

    const [xlsx] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export Invoices as Excel' }).click(),
    ]);
    expect(xlsx.suggestedFilename()).toMatch(/^invoices-.*\.xlsx$/);
    const bytes = await readFile((await xlsx.path())!);
    expect(bytes.subarray(0, 2).toString()).toBe('PK');

    await page.goto('/customers');
    await page.getByRole('button', { name: 'Export Customers' }).click();
    const [fromList] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Export to CSV' }).click(),
    ]);
    expect(fromList.suggestedFilename()).toMatch(/^customers-.*\.csv$/);

    // Every list and transaction type the Export data page offers resolves to an engine model.
    for (const t of [...EXPORT_LISTS, ...EXPORT_TRANSACTIONS]) {
      const res = await request.get('/api/export', {
        headers: { ...headers, Accept: 'application/csv' },
        params: { resource: t.resource },
      });
      expect(res.status(), `export ${t.resource}`).toBe(200);
    }
  });

  await test.step('sales overview, all lists, feedback and privacy', async () => {
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/sales$/);
    await expect(page.getByRole('heading', { name: 'Sales overview' })).toBeVisible();
    await page.getByRole('button', { name: /not due yet/i }).click();
    await expect(page).toHaveURL(/\/invoices\?segment=notDue$/);
    await expect(page.getByText('Birchwood Dental').first()).toBeVisible();

    await page.keyboard.press('Control+Alt+l');
    await expect(page).toHaveURL(/\/lists$/);
    await page.getByRole('main').getByRole('link', { name: 'Vendors', exact: true }).click();
    await expect(page).toHaveURL(/\/vendors$/);

    await gear(page, 'Feedback');
    await expect(page.getByRole('link', { name: 'Report a problem or suggest a feature' })).toBeVisible();
    await gear(page, 'Privacy');
    await expect(page.getByRole('heading', { name: 'Privacy' })).toBeVisible();
    await expect(page.getByText(/usage tracking and error reporting are off/)).toBeVisible();
  });
});
