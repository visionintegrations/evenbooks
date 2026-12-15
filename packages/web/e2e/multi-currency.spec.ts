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

/**
 * Part 2 (slice 3): a EUR invoice at a typed rate, a partial payment at another rate, and a EUR bill (rate from the
 * stored rate) paid through Pay bills at another rate. The engine computes the gain or loss; the web only sends rates.
 */
test('multi-currency part 2: EUR invoice and payment, EUR bill and pay bills', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const get = async (path: string) => (await request.get(path, { headers })).json();
  const one = (r: { data?: unknown } & Record<string, unknown>) => (r.data ?? r) as Record<string, unknown>;

  await post('/api/ob/fx/settings/enable', {});
  const currencies = (await get('/api/currencies')) as
    { currency_code: string }[] | { data: { currency_code: string }[] };
  const codes = (Array.isArray(currencies) ? currencies : currencies.data).map((c) => c.currency_code);
  if (!codes.includes('EUR'))
    await post('/api/currencies', { currency_code: 'EUR', currency_name: 'Euro', currency_sign: '€' });
  await post('/api/ob/fx/rates', { currency_code: 'EUR', date: '2026-01-01', rate: '1.1' });

  const raw = await get('/api/accounts?structure=flat');
  const accounts: { id: number; slug: string }[] = raw.accounts;
  const income = accounts.find((a) => a.slug === 'sales-of-service-income')!;
  const officeExp = accounts.find((a) => a.slug === 'office-expenses')!;
  await post('/api/items', {
    name: 'Bakery consulting',
    type: 'service',
    sellable: true,
    sell_price: 1000,
    sell_account_id: income.id,
  });
  const customer = one(
    await post('/api/customers', {
      customer_type: 'business',
      display_name: 'Konditorei Abendrot',
      currency_code: 'EUR',
    }),
  );
  const vendor = one(await post('/api/vendors', { display_name: 'Moulin Vert SARL', currency_code: 'EUR' }));

  // Invoice: the currency box shows with the stored rate; a typed rate wins and both totals show.
  await page.goto(`/invoices/new?customerId=${customer.id}`);
  const box = page.getByRole('region', { name: 'Currency', exact: true });
  await expect(box.getByTestId('document-currency')).toHaveText('EUR');
  const rate = box.getByLabel('Exchange rate', { exact: true });
  await expect(rate).toHaveValue('1.1');
  const product = page.getByRole('combobox', { name: 'Product or service, line 1' });
  await product.click();
  await product.fill('Bakery consulting');
  await page
    .getByRole('option', { name: /^Bakery consulting/ })
    .first()
    .click();
  await page.getByLabel('Quantity, line 1').fill('1');
  await page.getByLabel('Quantity, line 1').blur();
  await rate.fill('1.2');
  await expect(box.getByTestId('foreign-total')).toContainText('1,000.00');
  await expect(box.getByTestId('home-total')).toHaveText('$1,200.00');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceId = page.url().split('/').pop()!;
  const invoice = one(await get(`/api/sale-invoices/${invoiceId}`));
  expect(invoice.currency_code).toBe('EUR');
  expect(Number(invoice.exchange_rate)).toBe(1.2);
  // Edit mode keeps the stored rate.
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Currency', exact: true }).getByLabel('Exchange rate', { exact: true }),
  ).toHaveValue('1.2');

  // Receive 400 EUR at 1.25.
  await page.getByRole('link', { name: 'Receive payment' }).click();
  await expect(page.locator('#pay-amount')).toHaveValue('1,000.00');
  await page.locator('#pay-amount').fill('400');
  await page.locator('#pay-amount').blur();
  const payBox = page.getByRole('region', { name: 'Currency', exact: true });
  await expect(payBox.getByLabel('Exchange rate', { exact: true })).toHaveValue('1.1');
  await payBox.getByLabel('Exchange rate', { exact: true }).fill('1.25');
  await expect(payBox.getByTestId('home-total')).toHaveText('$500.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Payment \S* ?of €400\.00 saved\./)).toBeVisible();
  const payments = (await get('/api/payments-received?page_size=10')).data as Record<string, unknown>[];
  expect(payments).toHaveLength(1);
  expect(Number(payments[0]!.exchange_rate)).toBe(1.25);
  expect(Number(one(await get(`/api/sale-invoices/${invoiceId}`)).due_amount)).toBe(600);

  // A EUR bill without a rate takes the stored one (engine R5); the bill form shows it.
  const bill = one(
    await post('/api/bills', {
      vendor_id: vendor.id,
      bill_date: '2026-11-01',
      due_date: '2026-11-30',
      bill_number: 'MV-1',
      open: true,
      entries: [{ index: 1, cost_account_id: officeExp.id, description: 'Flour', quantity: 1, rate: 500 }],
    }),
  );
  expect(Number(one(await get(`/api/bills/${bill.id}`)).exchange_rate)).toBe(1.1);
  await page.goto(`/bills/${bill.id}`);
  await expect(
    page.getByRole('region', { name: 'Currency', exact: true }).getByLabel('Exchange rate', { exact: true }),
  ).toHaveValue('1.1');

  // Pay bills: one rate for EUR bills, sent on the vendor's payment.
  await page.goto('/pay-bills');
  await page.getByLabel('Pay bill MV-1').click();
  const rates = page.getByRole('region', { name: 'Exchange rates', exact: true });
  const eurRate = rates.getByLabel('Exchange rate for EUR bills', { exact: true });
  await expect(eurRate).toHaveValue('1.1');
  await eurRate.fill('1.15');
  await expect(rates).toContainText('$575.00');
  await expect(page.getByTestId('pay-bills-total')).toHaveText('€500.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^1 bill payment of €500\.00 saved\./)).toBeVisible();
  await expect(page).not.toHaveURL(/\/pay-bills/);
  const billPayments = (await get('/api/bill-payments?page_size=10')).data as Record<string, unknown>[];
  expect(billPayments).toHaveLength(1);
  expect(Number(billPayments[0]!.exchange_rate)).toBe(1.15);
  expect(Number(one(await get(`/api/bills/${bill.id}`)).due_amount)).toBe(0);
});
