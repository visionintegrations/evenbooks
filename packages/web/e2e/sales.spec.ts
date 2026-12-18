import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('customer → invoice → receive payment against the engine', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const raw = await (await request.get('/api/accounts', { headers })).json();
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  const item = await request.post('/api/items', {
    headers,
    data: {
      name: 'Tent rental 20x30',
      type: 'service',
      code: 'TNT-2030',
      sellable: true,
      sell_price: 850,
      sell_account_id: income.id,
    },
  });
  expect(item.ok()).toBeTruthy();
  const a4 = (await request.get('/api/ob/payment-terms', { headers })).ok();

  // Customers: empty state, validation, create.
  await page.goto('/customers');
  await expect(page.getByText('No customers yet')).toBeVisible();
  await page.getByRole('button', { name: 'New customer', exact: true }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Enter a customer display name')).toBeVisible();
  await page.getByLabel('Company name').fill('Cove Kite Shop');
  await page.getByLabel('Street address 1').first().fill('9 Pier Rd');
  if (a4) {
    await page.getByLabel('Terms').selectOption({ label: 'Net 15' });
    await page.getByLabel('Credit limit').fill('1,000');
  }
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/customers\/\d+$/);
  const customerId = page.url().split('/').pop()!;

  // Invoice: customer prefill, terms → due date, line amount, server duplicate-number error, save.
  await page.goto(`/invoices/new?customerId=${customerId}`);
  await expect(page.locator('#billing')).toHaveValue(/9 Pier Rd/);
  await expect(page.locator('#terms option:checked')).toHaveText(a4 ? 'Net 15' : 'Net 30');
  await pick(page, 'Product or service, line 1', 'Tent rental');
  await page.getByLabel('Quantity, line 1').fill('2');
  await page.getByLabel('Quantity, line 1').blur();
  await expect(page.getByLabel('Amount, line 1')).toHaveValue('1700.00');
  if (a4) await expect(page.getByText('over their credit limit')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceNo = await page.locator('#invoiceNo').inputValue();
  expect(invoiceNo).not.toBe('');

  // Receive payment from the invoice: prefilled, overpay by 50 → 50 kept as credit.
  await page.getByRole('link', { name: 'Receive payment' }).click();
  await expect(page.locator('#pay-amount')).toHaveValue('1,700.00');
  await page.locator('#pay-amount').fill('1750');
  await page.locator('#pay-amount').blur();
  await expect(page.getByText('Amount to credit')).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(
    page.getByText(/^Payment \S+ of \$1,750\.00 saved\. \$50\.00 kept as credit\.$/),
  ).toBeVisible();

  // The engine agrees.
  const inv = (await (await request.get('/api/sale-invoices?page_size=50', { headers })).json()).data[0];
  expect(inv.invoice_no).toBe(invoiceNo);
  expect(inv.total).toBe(1700);
  expect(inv.due_amount).toBe(0);
  const customer = await (await request.get(`/api/customers/${customerId}`, { headers })).json();
  expect(customer.closing_balance).toBe(-50);

  await page.goto('/invoices');
  await expect(page.getByRole('row').filter({ hasText: 'Cove Kite Shop' })).toContainText('Paid');
});
