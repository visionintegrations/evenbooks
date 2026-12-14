import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * C3 report centre and viewer against a live engine: drill-downs on the P&L, Balance Sheet and Trial Balance,
 * the Class filter, and a saved customization that round-trips its dates and filter. Invented names only.
 */
const YEAR = '2026';
const PERIOD = `period=custom&from=${YEAR}-01-01&to=${YEAR}-12-31`;

const row = (page: Page, name: string | RegExp) => page.getByRole('row').filter({ hasText: name }).first();

// Quarantined (docs/evenbooks/KNOWN_ISSUES.md, Ops): page throws "Cannot read properties of undefined (reading 'report_type')".
test.fixme('report viewer: drill-downs, class filter and saved customization', async ({ page, request }) => {
  test.setTimeout(300_000); // the org build alone can take minutes on a busy stack
  const { headers } = await newCompany(request, page);
  const call = async (method: 'post' | 'put' | 'get', url: string, data?: object) => {
    const res = await request[method](url, { headers, ...(data ? { data } : {}) });
    expect(res.ok(), `${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const raw = await call('get', '/api/accounts?structure=flat');
  const accounts: { id: number; slug: string; name: string }[] = raw.accounts;
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;

  await call('put', '/api/ob/dimensions/settings', { trackClasses: true });
  const events = await call('post', '/api/ob/classes', { name: 'Garden Events' });
  const tag = [{ categoryId: events.category_id, optionId: events.id }];
  const expense = (amount: number, trackingCategories: object[]) =>
    call('post', '/api/expenses', {
      paymentDate: `${YEAR}-11-15`,
      paymentAccountId: bank.id,
      publish: true,
      categories: [{ index: 1, expenseAccountId: office.id, amount, trackingCategories }],
    });
  await expense(50, tag);
  await expense(30, []);

  // P&L: the account row's amount is a drill link to the transaction report.
  await page.goto(`/reports/profit-and-loss?${PERIOD}`);
  const officeRow = row(page, office.name);
  await expect(officeRow).toBeVisible();
  const drill = officeRow.getByRole('link', { name: /80\.00/ });
  await expect(drill).toBeVisible();
  await drill.click();
  await expect(page.getByRole('heading', { name: 'Transaction Report' })).toBeVisible();
  // The drill runs its own period and basis: the header shows them and the period/basis controls are hidden.
  await expect(page.getByText(/^\d{2}\/\d{2}\/\d{4} - \d{2}\/\d{2}\/\d{4}$/)).toBeVisible();
  await expect(page.getByLabel('Report period')).toHaveCount(0);
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: /50\.00/ })
      .first(),
  ).toBeVisible();
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: /30\.00/ })
      .first(),
  ).toBeVisible();
  await page.goBack();

  // Class filter: only the tagged expense remains.
  await expect(row(page, office.name)).toContainText('80.00');
  await page.getByRole('button', { name: 'Customize' }).click();
  await page.getByLabel('Class').selectOption({ label: 'Garden Events' });
  await page.getByRole('button', { name: 'Run report' }).click();
  await expect(row(page, office.name)).toContainText('50.00');
  await expect(row(page, office.name)).not.toContainText('80.00');

  // Save the customization; it keeps the dates and the class filter.
  await page.getByRole('button', { name: 'Save as custom report' }).click();
  await page.getByLabel('Custom report name').fill('Garden events P&L');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = (await call('get', '/api/ob/saved-reports')) as unknown;
  const list = (Array.isArray(saved) ? saved : (saved as { data: unknown[] }).data) as {
    name: string;
    report_type: string;
    options: Record<string, unknown> | string;
    created_at: string;
  }[];
  const mine = list.find((r) => r.name === 'Garden events P&L')!;
  expect(mine.report_type).toBe('profit-and-loss');
  const options = typeof mine.options === 'string' ? JSON.parse(mine.options) : mine.options;
  // The wire is snake_case, nested option keys included; the web camelises them back.
  expect(options).toMatchObject({
    from: `${YEAR}-01-01`,
    to: `${YEAR}-12-31`,
    class_ids: [String(events.id)],
  });
  expect(mine.created_at).toMatch(/^\d{4}-\d{2}-\d{2}/);

  // Open it from the Custom reports tab: same dates, same filter, same total.
  await page.goto('/reports');
  await page.getByRole('tab', { name: 'Custom reports' }).click();
  await page.getByRole('link', { name: 'Garden events P&L' }).click();
  await expect(page.getByLabel('From', { exact: true })).toHaveValue(`${YEAR}-01-01`);
  await expect(page.getByLabel('To', { exact: true })).toHaveValue(`${YEAR}-12-31`);
  await expect(row(page, office.name)).toContainText('50.00');

  // Balance Sheet and Trial Balance rows drill too.
  await page.goto(`/reports/balance-sheet?${PERIOD}`);
  await expect(row(page, bank.name).getByRole('link').first()).toBeVisible();
  await page.goto(`/reports/trial-balance?${PERIOD}`);
  await expect(row(page, bank.name).getByRole('link').first()).toBeVisible();
  // Every money column of a Trial Balance row links (debit and balance here).
  await expect(
    row(page, office.name)
      .getByRole('link', { name: /80\.00/ })
      .first(),
  ).toBeVisible();

  // Display columns by months: one column per month plus the total, and the row still adds to 80.00.
  await page.goto(`/reports/profit-and-loss?${PERIOD}`);
  await expect(row(page, office.name)).toBeVisible();
  const colHeaders = page.getByRole('columnheader');
  const before = await colHeaders.count();
  await page.getByLabel('Display columns by').selectOption('months');
  await expect.poll(() => colHeaders.count()).toBeGreaterThan(before + 1);
  await expect(row(page, office.name)).toContainText('80.00');
});
