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

/**
 * Part 3 (slice 4): the whole flow through the reports. Setup goes through the API (parts 1 and 2 cover the forms):
 * a EUR invoice of 1,000.00 at 1.2 and a payment of 400.00 at 1.25 (relief 480.00, cash 500.00: a realized gain of
 * 20.00), and a EUR bill of 500.00 at 1.2 (booked 600.00). Then the lists, the A/R and A/P aging foreign columns,
 * the realized report, a month-end revaluation at 1.3 (A/R: open 600.00 EUR booked 720.00, revalued 780.00, +60.00;
 * A/P: 500.00 EUR booked 600.00, revalued 650.00, −50.00; net +10.00), the unrealized report, and voiding it.
 * No P&L check: "Exchange Gain or Loss" is an other-expense account (a gain shows as a negative expense) and the
 * revaluation reverses on the next day, so the line's figure depends on the P&L dates and sign display; the
 * realized and unrealized reports above are the engine's own figures for it.
 */
test('multi-currency part 3: lists, aging, realized and unrealized gain/loss, revalue and void', async ({
  page,
  request,
}) => {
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

  const accounts: { id: number; slug: string; account_type: string; currency_code?: string }[] = (
    await get('/api/accounts?structure=flat')
  ).accounts;
  const income = accounts.find((a) => a.slug === 'sales-of-service-income')!;
  const bank = accounts.find(
    (a) => a.account_type === 'bank' && (!a.currency_code || a.currency_code === 'USD'),
  )!;
  const item = one(
    await post('/api/items', {
      name: 'Pastry consulting',
      type: 'service',
      sellable: true,
      sell_price: 1000,
      sell_account_id: income.id,
    }),
  );
  const customer = one(
    await post('/api/customers', {
      customer_type: 'business',
      display_name: 'Patisserie Morgenrot',
      currency_code: 'EUR',
    }),
  );
  const invoice = one(
    await post('/api/sale-invoices', {
      customer_id: customer.id,
      invoice_date: '2026-11-02',
      due_date: '2026-12-31',
      invoice_no: 'EU-301',
      delivered: true,
      exchange_rate: '1.2',
      entries: [{ index: 1, item_id: item.id, rate: 1000, quantity: 1 }],
    }),
  );
  await post('/api/payments-received', {
    customer_id: customer.id,
    payment_date: '2026-11-10',
    payment_receive_no: 'EU-P301',
    deposit_account_id: bank.id,
    amount: 400,
    exchange_rate: 1.25,
    entries: [{ invoice_id: invoice.id, payment_amount: 400 }],
  });
  expect(Number(one(await get(`/api/sale-invoices/${invoice.id}`)).due_amount)).toBe(600);
  // Purchase side: a EUR vendor's open bill of 500.00 at 1.2.
  const officeExp = accounts.find((a) => a.slug === 'office-expenses')!;
  const vendor = one(await post('/api/vendors', { display_name: 'Muehle Silberwind', currency_code: 'EUR' }));
  await post('/api/bills', {
    vendor_id: vendor.id,
    bill_date: '2026-11-05',
    due_date: '2026-12-31',
    bill_number: 'EU-B301',
    open: true,
    exchange_rate: '1.2',
    entries: [{ index: 1, cost_account_id: officeExp.id, description: 'Flour', quantity: 1, rate: 500 }],
  });

  // Sales list: foreign amount and its home equivalent at the invoice's own rate.
  await page.goto('/sales/all');
  const sales = page.getByRole('table', { name: 'Sales transactions' });
  await expect(sales.getByRole('columnheader', { name: /Foreign amount/ })).toBeVisible();
  await expect(sales.getByRole('columnheader', { name: /Amount \(USD\)/ })).toBeVisible();
  const invoiceRow = sales.getByRole('row').filter({ hasText: 'EU-301' });
  await expect(invoiceRow).toContainText('1,000.00 EUR');
  await expect(invoiceRow).toContainText('$1,200.00');

  // Customer page: the customer's documents in EUR, with a home column.
  await page.goto(`/customers/${customer.id}`);
  const txns = page.getByRole('table', { name: 'Transactions' });
  await expect(txns.getByRole('columnheader', { name: /Total \(USD\)/ })).toBeVisible();
  const custInvoice = txns.getByRole('row').filter({ hasText: 'EU-301' });
  await expect(custInvoice).toContainText('1,000.00 EUR');
  await expect(custInvoice).toContainText('$1,200.00');

  // A/R aging summary: home totals from the engine, the foreign balance per contact.
  await page.goto('/reports/ar-aging-summary');
  const aging = page.getByRole('table', { name: /receivable aging summary/i });
  await expect(aging.getByRole('columnheader', { name: 'Foreign balance' })).toBeVisible();
  await expect(aging.getByRole('row').filter({ hasText: 'Patisserie Morgenrot' })).toContainText(
    '600.00 EUR',
  );

  // A/P aging summary: the bill's foreign balance on the vendor's row.
  await page.goto('/reports/ap-aging-summary');
  const apAging = page.getByRole('table', { name: /payable aging summary/i });
  await expect(apAging.getByRole('columnheader', { name: 'Foreign balance' })).toBeVisible();
  await expect(apAging.getByRole('row').filter({ hasText: 'Muehle Silberwind' })).toContainText('500.00 EUR');

  // Realized gain/loss: +20.00 on the payment, the same figure the engine reports.
  const realized = await get('/api/ob/fx/reports/realized-gain-loss?from_date=2026-01-01&to_date=2026-12-31');
  expect(Number(realized.total)).toBe(20);
  await page.goto('/reports/realized-gain-loss');
  await page.getByLabel('From', { exact: true }).fill('2026-01-01');
  await page.getByLabel('To', { exact: true }).fill('2026-12-31');
  await expect(page.getByTestId('fx-realized-total')).toHaveText('$20.00');

  // Unrealized at month end, at the stored rate 1.1: A/R 600.00 EUR booked 720.00, revalued 660.00 → −60.00;
  // A/P 500.00 EUR booked 600.00, revalued 550.00 → +50.00. Net −10.00.
  await page.goto('/reports/unrealized-gain-loss');
  await page.getByLabel('As of', { exact: true }).fill('2026-11-30');
  await expect(page.getByTestId('fx-unrealized-rates')).toContainText('1 EUR = 1.1 USD');
  await expect(page.getByRole('row').filter({ hasText: 'EU-B301' })).toBeVisible();
  await expect(page.getByTestId('fx-unrealized-total')).toHaveText('-$10.00');
  await expect(page.getByText('No revaluations yet.')).toBeVisible();

  // Revalue now at 1.3: +60.00 on the invoice, −50.00 on the bill, +10.00 posted, reversed on 1 December.
  await page.getByRole('button', { name: 'Revalue now' }).click();
  const dialog = page.getByRole('dialog', { name: 'Revalue foreign balances' });
  const rate = dialog.getByLabel('1 EUR = ? USD', { exact: true });
  await expect(rate).toHaveValue('1.1');
  await rate.fill('1.3');
  await dialog.getByRole('button', { name: 'Post revaluation' }).click();
  await expect(dialog).toBeHidden();
  const history = page.getByRole('table', { name: 'Revaluations' });
  const runRow = history.getByRole('row').filter({ hasText: 'EUR 1.3' });
  await expect(runRow).toContainText('$10.00');
  await expect(runRow).toContainText('Posted');
  const runs = (await get('/api/ob/fx/revaluations')).revaluations as {
    id: number;
    date: string;
    reversal_date: string;
    status: string;
    gain_loss: string;
    rates: { currency_code: string; rate: string }[];
  }[];
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ date: '2026-11-30', reversal_date: '2026-12-01', status: 'posted' });
  expect(Number(runs[0]!.gain_loss)).toBe(10);
  expect(runs[0]!.rates.map((r) => [r.currency_code, Number(r.rate)])).toEqual([['EUR', 1.3]]);
  // The report for that date now names the posted run.
  await expect(page.getByTestId('fx-posted-note')).toContainText('$10.00');

  // Void it (asks first); the record stays as Voided.
  await history.getByRole('button', { name: /^Void revaluation of / }).click();
  const confirm = page.getByRole('dialog', { name: 'Void this revaluation?' });
  await confirm.getByRole('button', { name: 'Void', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(runRow).toContainText('Voided');
  await expect(history.getByRole('button', { name: /^Void revaluation of / })).toHaveCount(0);
  expect(((await get('/api/ob/fx/revaluations')).revaluations as { status: string }[])[0]!.status).toBe(
    'voided',
  );
  await expect(page.getByTestId('fx-posted-note')).toHaveCount(0);
});

/**
 * Part 4 (fx-3b web): a foreign payment shows the engine's gain/loss preview before save and the same realized amount
 * after save; a transfer into a EUR bank account saves with a typed rate. Invoice of 1,000.00 EUR at 1.2 (booked
 * 1,200.00); paid in full at 1.25 (1,250.00): a realized gain of 50.00. Invented names only.
 */
test('multi-currency part 4: payment gain/loss preview and saved, foreign transfer with a rate', async ({
  page,
  request,
}) => {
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

  const accounts: { id: number; slug: string }[] = (await get('/api/accounts?structure=flat')).accounts;
  const income = accounts.find((a) => a.slug === 'sales-of-service-income')!;
  const item = one(
    await post('/api/items', {
      name: 'Strudel consulting',
      type: 'service',
      sellable: true,
      sell_price: 1000,
      sell_account_id: income.id,
    }),
  );
  const customer = one(
    await post('/api/customers', {
      customer_type: 'business',
      display_name: 'Backstube Nordlicht',
      currency_code: 'EUR',
    }),
  );
  const invoice = one(
    await post('/api/sale-invoices', {
      customer_id: customer.id,
      invoice_date: '2026-11-03',
      due_date: '2026-12-31',
      invoice_no: 'EU-401',
      delivered: true,
      exchange_rate: '1.2',
      entries: [{ index: 1, item_id: item.id, rate: 1000, quantity: 1 }],
    }),
  );

  // Receive payment: the FX open-invoices list with the home balance, the resolved rate, then the live preview.
  await page.goto(`/invoices/${invoice.id}`);
  await page.getByRole('link', { name: 'Receive payment' }).click();
  await expect(page.locator('#pay-amount')).toHaveValue('1,000.00');
  await expect(page.getByTestId('balance-home')).toHaveText('$1,200.00');
  // A fixed date inside this test's data (after the invoice, after the stored rate).
  await page.locator('#pay-date').fill('2026-12-10');
  const payBox = page.getByRole('region', { name: 'Currency', exact: true });
  const payRate = payBox.getByLabel('Exchange rate', { exact: true });
  await expect(payRate).toHaveValue('1.1');
  await payRate.fill('1.25');
  await expect(payBox.getByTestId('gain-loss-preview')).toHaveText('Exchange gain on this payment: $50.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Payment \S* ?of €1,000\.00 saved\./)).toBeVisible();

  const payments = (await get('/api/payments-received?page_size=10')).data as Record<string, unknown>[];
  expect(payments).toHaveLength(1);
  const paymentId = payments[0]!.id;
  const saved = await get(`/api/payments-received/${paymentId}`);
  const savedFx = { ...one(saved), ...saved } as Record<string, unknown>;
  expect(savedFx.realized_gain_loss).toMatchObject({ amount: '50.00', currency_code: 'USD' });

  // The saved payment shows its rate, currency and the posted gain; the edit preview agrees.
  await page.goto(`/payments/${paymentId}`);
  const viewBox = page.getByRole('region', { name: 'Currency', exact: true });
  await expect(viewBox.getByTestId('document-currency')).toHaveText('EUR');
  await expect(viewBox.getByLabel('Exchange rate', { exact: true })).toHaveValue('1.25');
  await expect(viewBox.getByTestId('realized-gain-loss')).toHaveText('Realized exchange gain: $50.00');
  await expect(viewBox.getByTestId('gain-loss-preview')).toHaveText('Exchange gain on this payment: $50.00');

  // Transfer from the home bank into a EUR bank account: the amount is in EUR and saves with the typed rate.
  await post('/api/accounts', { name: 'Sparkasse EUR', account_type: 'bank', currency_code: 'EUR' });
  await post('/api/accounts', { name: 'Hafen Operating', account_type: 'bank' });
  await page.goto('/transfers/new');
  const from = page.getByRole('combobox', { name: 'Transfer funds from' });
  await from.click();
  await from.fill('Hafen');
  await page.getByRole('option', { name: /^Hafen Operating/ }).click();
  const to = page.getByRole('combobox', { name: 'Transfer funds to' });
  await to.click();
  await to.fill('Sparkasse');
  await page.getByRole('option', { name: /^Sparkasse EUR/ }).click();
  await page.locator('#tr-date').fill('2026-12-10');
  await page.locator('#tr-amount').fill('100');
  await page.locator('#tr-amount').blur();
  const trBox = page.getByRole('region', { name: 'Currency', exact: true });
  await expect(trBox.getByTestId('document-currency')).toHaveText('EUR');
  const trRate = trBox.getByLabel('Exchange rate', { exact: true });
  await expect(trRate).toHaveValue('1.1');
  await trRate.fill('1.3');
  await expect(trBox.getByTestId('home-total')).toHaveText('$130.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/transfers\/\d+$/);
  const transferId = page.url().split('/').pop()!;
  const tx = one(await get(`/api/banking/transactions/${transferId}`));
  expect(Number(tx.exchange_rate)).toBe(1.3);
  expect(Number(tx.amount)).toBe(100);
});
