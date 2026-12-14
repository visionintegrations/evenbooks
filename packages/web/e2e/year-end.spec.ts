import { expect, test } from '@playwright/test';
import { newCompany } from './session';

test('fiscal year start month, close the books and fiscal report periods', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);

  await page.goto('/settings/accounting');
  await expect(page.getByRole('heading', { name: 'Accounting' })).toBeVisible();
  await expect(page.getByText('January', { exact: true })).toBeVisible();

  // First month of fiscal year -> April, saved to the engine.
  await page.getByRole('button', { name: 'Edit First month of fiscal year' }).click();
  await page.getByRole('combobox', { name: 'First month of fiscal year' }).selectOption('April');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('April', { exact: true })).toBeVisible();
  const fy = await (await request.get('/api/ob/fiscal-year?date=2026-12-13', { headers })).json();
  expect(fy.data.start_month).toBe(4);
  expect(fy.data.this_fiscal_year).toEqual({ from: '2026-04-01', to: '2027-03-31' });

  // Close the books with a password.
  await page.getByRole('button', { name: 'Edit Close the books' }).click();
  await page.getByRole('checkbox', { name: 'Close the books' }).check();
  await page.getByLabel('Closing date').fill('2025-12-31');
  await page.getByLabel(/ask for the closing-date password/).check();
  await page.getByLabel('Password', { exact: true }).fill('Closed-2025');
  await page.getByLabel('Confirm password').fill('Closed-2025');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Closed through .* password needed for changes/)).toBeVisible();
  const closing = await (await request.get('/api/closing-date', { headers })).json();
  expect(closing.data).toMatchObject({ closing_date: '2025-12-31', mode: 'password', has_password: true });

  // A backdated write now needs the password.
  const accounts = (await (await request.get('/api/accounts?structure=flat', { headers })).json())
    .accounts as {
    id: number;
    slug: string;
  }[];
  const bank = accounts.find((a) => a.slug === 'bank-account')!;
  const sales =
    accounts.find((a) => a.slug === 'sales-of-product-income') ??
    accounts.find((a) => a.slug === 'other-income')!;
  const backdated = await request.post('/api/manual-journals', {
    headers,
    data: {
      date: '2025-12-15',
      journal_number: 'YE-E2E-1',
      publish: true,
      entries: [
        { index: 1, account_id: bank.id, debit: 10, credit: 0 },
        { index: 2, account_id: sales.id, debit: 0, credit: 10 },
      ],
    },
  });
  expect(backdated.status()).toBe(400);
  expect((await backdated.json()).errors[0].type).toBe('CLOSING_DATE_PASSWORD_REQUIRED');

  // Reopen the books.
  await page.getByRole('button', { name: 'Edit Close the books' }).click();
  await page.getByRole('checkbox', { name: 'Close the books' }).uncheck();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Off', { exact: true })).toBeVisible();

  // The P&L period list offers fiscal-year presets computed from April.
  await page.goto('/reports/profit-and-loss');
  const period = page.locator('#rp-period');
  await expect(period.locator('option', { hasText: 'This fiscal year-to-date' })).toHaveCount(1);
  await period.selectOption('last_fiscal_year');
  await expect(page.locator('#rp-from')).toHaveValue(/^\d{4}-04-01$/);
  await expect(page.locator('#rp-to')).toHaveValue(/^\d{4}-03-31$/);
});
