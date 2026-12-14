import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/** C2 sales tax hub smoke test against the engine. Invented names only. */
test('sales tax hub: add an agency, see it on the overview, open the liability report', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);

  await page.goto('/sales-tax');
  await expect(page.getByRole('heading', { name: 'Sales tax' })).toBeVisible();
  await expect(page.getByText('No tax agencies yet')).toBeVisible();

  await page.getByRole('button', { name: 'Add agency' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add a tax agency' });
  await dialog.getByLabel('Agency name').fill('Hollow Creek Revenue Board');
  await dialog.getByLabel('Filing frequency').selectOption('monthly');
  await dialog.getByLabel('Start of first period').fill('2026-01-01');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  const table = page.getByRole('table', { name: 'Tax agencies' });
  const row = table.getByRole('row', { name: /Hollow Creek Revenue Board/ });
  await expect(row).toBeVisible();
  await expect(row.getByText(/^(Upcoming|Due|Overdue)$/)).toBeVisible();

  const res = await (await request.get('/api/ob/sales-tax/agencies', { headers })).json();
  expect(res.agencies).toEqual([
    expect.objectContaining({
      name: 'Hollow Creek Revenue Board',
      filing_frequency: 'monthly',
      reporting_method: 'accrual',
    }),
  ]);

  // The agency's returns: periods table and the current period's return.
  await row.getByRole('link', { name: 'Hollow Creek Revenue Board' }).click();
  await expect(page.getByRole('table', { name: 'Filing periods' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Sales tax return' })).toBeVisible();
  await expect(page.getByTestId('return-owed')).toHaveText('$0.00');

  // File the oldest open period (January), then the engine reports it filed.
  const panel = page.getByRole('complementary', { name: 'Sales tax return' });
  await panel.getByRole('button', { name: 'File return' }).click();
  await page
    .getByRole('dialog', { name: 'File return' })
    .getByRole('button', { name: 'Mark as filed' })
    .click();
  await expect(panel.getByText('Filed', { exact: true })).toBeVisible();
  // A filed period still takes payments (file, then pay); only adjustments are refused.
  await expect(panel.getByRole('button', { name: 'Record tax payment' })).toBeEnabled();
  await expect(panel.getByRole('button', { name: 'Record adjustment' })).toBeDisabled();
  const agencyId = res.agencies[0].id;
  const periods = await (
    await request.get(`/api/ob/sales-tax/agencies/${agencyId}/periods`, { headers })
  ).json();
  expect(periods.periods[0]).toMatchObject({ period_start: '2026-01-01', status: 'filed' });

  await page.getByRole('link', { name: 'Liability report' }).click();
  await expect(page.getByRole('heading', { name: 'Sales Tax Liability Report' })).toBeVisible();
  await expect(page.getByTestId('liability-total-owed')).toHaveText('$0.00');
});
