import { expect, test, type Page } from '@playwright/test';

/**
 * Mileage (M7-3d-b) on the sample data ("Explore with sample data"): no engine needed.
 * The engine wire is pinned by the stubbed-fetch tests in `src/data/engine/mileage.test.ts`.
 */
async function sampleSession(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Explore with sample data/ }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('mileage: trips list, add trip with billable customer, edit and delete', async ({ page }) => {
  await sampleSession(page);
  await page.getByRole('link', { name: 'Mileage', exact: true }).first().click();
  await expect(page).toHaveURL(/\/mileage$/);
  const table = page.getByRole('table', { name: 'Trips' });
  const venue = table.getByRole('row', { name: /Venue walk-through/ });
  await expect(venue).toContainText('Delivery van');
  await expect(venue).toContainText('87.00');
  // M7-3d-c: billable at the sample billable rate 0.80 (120 mi = 96.00), not yet on an invoice.
  await expect(venue).toContainText('Not yet billed · 96.00');
  await expect(table.getByRole('row', { name: /Trade show/ })).toContainText('No rate');

  await page.getByRole('button', { name: 'Add trip' }).click();
  const form = page.getByRole('form', { name: 'Trip' });
  await form.getByLabel('Trip date *').fill('2026-11-20');
  await form.getByLabel('Vehicle *').selectOption({ label: 'Delivery van' });
  await form.getByLabel('Miles *').fill('10.125');
  await form.getByLabel('Purpose', { exact: true }).fill('Linen drop-off');
  await expect(form.getByRole('checkbox', { name: 'Billable' })).toHaveCount(0);
  await form.getByRole('combobox', { name: 'Customer' }).click();
  await page.getByRole('option', { name: /^Cedar Hall Venue/ }).click();
  await form.getByRole('checkbox', { name: 'Billable' }).click();
  await form.getByLabel('Start place').fill('Warehouse');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByText('Enter miles above 0, with up to 2 decimal places.')).toBeVisible();
  await form.getByLabel('Miles *').fill('10.5');
  await form.getByRole('button', { name: 'Save' }).click();
  const added = table.getByRole('row', { name: /Linen drop-off/ });
  // 10.5 × 0.725 = 7.6125 → 7.61
  await expect(added).toContainText('10.50');
  await expect(added).toContainText('7.61');
  await expect(added).toContainText('Cedar Hall Venue');
  await expect(added).toContainText('Billable');

  await added.getByRole('button', { name: /^Edit trip/ }).click();
  await expect(form.getByLabel('Miles *')).toHaveValue('10.5');
  await form.getByLabel('Miles *').fill('20');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(table.getByRole('row', { name: /Linen drop-off/ })).toContainText('14.50');

  page.once('dialog', (d) => void d.accept());
  await table
    .getByRole('row', { name: /Linen drop-off/ })
    .getByRole('button', { name: /^Delete trip/ })
    .click();
  await expect(table.getByRole('row', { name: /Linen drop-off/ })).toHaveCount(0);
});

test('mileage: vehicles tab, delete in use, make inactive', async ({ page }) => {
  await sampleSession(page);
  await page.goto('/mileage');
  await page.getByRole('tab', { name: 'Vehicles' }).click();
  await expect(page).toHaveURL(/tab=vehicles/);
  const table = page.getByRole('table', { name: 'Vehicles' });
  const van = table.getByRole('row', { name: /Delivery van/ });
  page.once('dialog', (d) => void d.accept());
  await van.getByRole('button', { name: 'Delete Delivery van' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'This vehicle has trips logged, so it can’t be deleted. Make it inactive to hide it instead.',
  );
  await van.getByRole('button', { name: 'Make inactive' }).click();
  await expect(van).toContainText('Inactive');
});

test('mileage: Mileage Deduction report, missing rate, then a rate in settings', async ({ page }) => {
  await sampleSession(page);
  // In-app navigation only from here: a full page load would reset the sample data.
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Mileage Deduction' }).first().click();
  await expect(page).toHaveURL(/\/reports\/mileage-deduction$/);
  await page.getByLabel('From', { exact: true }).fill('2024-01-01');
  await page.getByLabel('To', { exact: true }).fill('2026-12-31');
  // The 2024 trip falls before the first rate: the report lists the date instead of a partial total.
  await expect(page.getByRole('alert')).toContainText('No mileage rate covers some business trips');
  await expect(page.getByRole('list', { name: 'Dates without a rate' })).toContainText('11/05/2024');

  await page.getByRole('link', { name: 'Go to mileage rates' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=expenses/);
  const rates = page.getByRole('table', { name: 'Mileage rates' });
  await expect(rates).toContainText('0.725');
  await page.getByRole('button', { name: 'Edit Mileage rates' }).click();
  await page.getByRole('button', { name: 'Add rate' }).click();
  await page.getByLabel('Effective from, row 3').fill('2024-01-01');
  await page.getByLabel('Rate per mile, row 3').fill('0.6550');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rates).toContainText('0.655');

  await page.goBack();
  await expect(page).toHaveURL(/\/reports\/mileage-deduction$/);
  await page.getByLabel('From', { exact: true }).fill('2024-01-01');
  await page.getByLabel('To', { exact: true }).fill('2026-12-31');
  const report = page.getByRole('table', { name: 'Mileage Deduction' });
  // 22 × 0.655 = 14.41; van 87.00 + 25.74 = 112.74; car 12.78; total 139.93
  await expect(report.getByRole('row', { name: 'Total for Old pickup' })).toContainText('14.41');
  await expect(report.getByRole('row', { name: 'Total for Delivery van' })).toContainText('112.74');
  await expect(page.getByTestId('mileage-total-deduction')).toHaveText('$139.93');
});
