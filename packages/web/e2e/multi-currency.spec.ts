import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M8-FX multi-currency, part 1 (slice 2, design/m8-fx-multi-currency.md): turn multi-currency on, add a currency
 * and a EUR rate, then a EUR customer, a EUR vendor and a EUR bank account. Parts 2 and 3 (forms, payments,
 * reports) come with slices 3 and 4. Invented names only.
 */
const currencyRow = (page: Page, code: string) =>
  page
    .getByRole('table', { name: 'Currencies' })
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: code, exact: true }) });

test('multi-currency part 1: switch, rates, EUR customer, vendor and bank account', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const get = async (path: string) => (await request.get(path, { headers })).json();

  // Off by default: the customer form has no currency picker.
  await page.goto('/customers');
  await page.getByRole('button', { name: 'New customer', exact: true }).click();
  await expect(page.getByLabel('Company name')).toBeVisible();
  await expect(page.locator('#cust-currency')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Settings → Advanced → Currency: turn it on (asks first; no way back in the app).
  await page.goto('/settings?tab=advanced');
  const section = page.getByRole('region', { name: 'Currency', exact: true });
  // Rows: Home currency, then Multi-currency.
  const multiCurrency = section.getByRole('definition').nth(1);
  await expect(section.getByRole('definition').first()).toHaveText('USD');
  await expect(multiCurrency).toHaveText(/^(On|Off)$/);
  // Idempotent: a retried run on a company already switched on skips the click.
  if ((await multiCurrency.textContent())?.trim() === 'Off') {
    await section.getByRole('button', { name: 'Turn on multi-currency' }).click();
    const confirm = page.getByRole('dialog', { name: 'Turn on multi-currency?' });
    await expect(confirm).toContainText('can’t be undone');
    await confirm.getByRole('button', { name: 'Turn on', exact: true }).click();
  }
  await expect(multiCurrency).toHaveText('On');
  await expect(section.getByRole('button', { name: 'Turn on multi-currency' })).toHaveCount(0);
  expect(await get('/api/ob/fx/settings')).toMatchObject({ enabled: true, base_currency: 'USD' });

  // Currencies: the home currency has no rate; add a currency that isn't seeded.
  await section.getByRole('link', { name: 'Currencies and exchange rates' }).click();
  await expect(page).toHaveURL(/\/currencies$/);
  await expect(currencyRow(page, 'USD')).toContainText('Home currency');
  await expect(currencyRow(page, 'USD').getByRole('button', { name: 'Remove USD' })).toHaveCount(0);
  for (const code of ['EUR', 'JPY']) {
    if ((await currencyRow(page, code).count()) > 0) continue;
    await page.getByRole('button', { name: 'Add currency' }).click();
    const add = page.getByRole('dialog', { name: 'Add currency' });
    await add.getByLabel('Currency', { exact: true }).selectOption(code);
    await add.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText(`${code} added.`)).toBeVisible();
  }
  await expect(currencyRow(page, 'EUR')).toContainText('No rate yet');

  // EUR rate: validation first, then a nine-decimal rate kept exact.
  await page.getByRole('button', { name: 'Exchange rates for EUR' }).click();
  await expect(page).toHaveURL(/\/currencies\?code=EUR$/);
  const rates = page.getByRole('region', { name: 'EUR exchange rates' });
  await rates.getByLabel('Date').fill('2026-12-01');
  await rates.getByLabel('1 EUR = ? USD').fill('0');
  await rates.getByRole('button', { name: 'Add rate' }).click();
  await expect(rates.getByText('The rate must be greater than 0')).toBeVisible();
  await rates.getByLabel('1 EUR = ? USD').fill('1.0123456789');
  await rates.getByRole('button', { name: 'Add rate' }).click();
  await expect(rates.getByText('Use at most 9 decimal places')).toBeVisible();
  await rates.getByLabel('1 EUR = ? USD').fill('1.084512345');
  await rates.getByRole('button', { name: 'Add rate' }).click();
  await expect(rates.getByRole('table', { name: 'EUR rates' })).toContainText('1 EUR = 1.084512345 USD');
  await expect(currencyRow(page, 'EUR')).toContainText('1 EUR = 1.084512345 USD');
  // The same date again comes back from the engine as an error in our words.
  await rates.getByLabel('Date').fill('2026-12-01');
  await rates.getByLabel('1 EUR = ? USD').fill('1.09');
  await rates.getByRole('button', { name: 'Add rate' }).click();
  await expect(rates.getByText('This currency already has a rate on that date').first()).toBeVisible();
  const stored = (await get('/api/ob/fx/rates')).data as {
    currency_code: string;
    date: string;
    rate: string;
  }[];
  expect(stored).toEqual([
    expect.objectContaining({ currency_code: 'EUR', date: '2026-12-01', rate: '1.084512345' }),
  ]);

  // EUR customer: the picker shows now and locks after save.
  await page.goto('/customers');
  await page.getByRole('button', { name: 'New customer', exact: true }).click();
  await page.getByLabel('Company name').fill('Lindenhof Bakery GmbH');
  await expect(page.locator('#cust-currency')).toHaveValue('USD');
  await page.locator('#cust-currency').selectOption('EUR');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/customers\/\d+$/);
  const customerId = page.url().split('/').pop()!;
  expect((await get(`/api/customers/${customerId}`)).currency_code).toBe('EUR');

  // EUR vendor.
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'New vendor' }).click();
  await page.locator('#vend-company').fill('Atelier Rivoli SARL');
  await page.locator('#vend-currency').selectOption('EUR');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Vendor “Atelier Rivoli SARL” saved\.$/)).toBeVisible();
  await expect(page).toHaveURL(/\/vendors\/\d+$/);
  const vendorId = page.url().split('/').pop()!;
  expect((await get(`/api/vendors/${vendorId}`)).currency_code).toBe('EUR');
  await expect(page.getByRole('button', { name: 'Edit' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Edit' }).first().click();
  await expect(page.locator('#vend-currency')).toBeDisabled();
  await expect(page.getByText('A vendor’s currency is fixed once the vendor is saved.')).toBeVisible();
  await page.keyboard.press('Escape');

  // EUR bank account; expense accounts get no currency picker.
  await page.goto('/chart-of-accounts');
  await page.getByRole('button', { name: 'New account' }).click();
  const dialog = page.getByRole('dialog', { name: 'New account' });
  await dialog.getByLabel('Account type').selectOption('expense');
  await expect(dialog.locator('#acc-currency')).toHaveCount(0);
  await dialog.getByLabel('Account type').selectOption('bank');
  await dialog.getByLabel('Account name').fill('Euro Checking');
  await dialog.locator('#acc-currency').selectOption('EUR');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Account “Euro Checking” saved.')).toBeVisible();
  const table = page.getByRole('table', { name: 'Chart of accounts' });
  await expect(table.locator('thead').getByText('Currency', { exact: true })).toBeVisible();
  await expect(
    table.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Euro Checking', exact: true }) }),
  ).toContainText('EUR');
  const accounts = (await get('/api/accounts?structure=flat')) as
    { name: string; currency_code: string }[] | { accounts: { name: string; currency_code: string }[] };
  const list = Array.isArray(accounts) ? accounts : accounts.accounts;
  expect(list.find((a) => a.name === 'Euro Checking')?.currency_code).toBe('EUR');

  // EUR is now in use: it can't be removed from the list.
  await page.goto('/currencies');
  await expect(currencyRow(page, 'EUR')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove EUR' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove JPY' })).toBeVisible();
  expect((await get('/api/ob/fx/settings')).in_use).toBe(true);
});
