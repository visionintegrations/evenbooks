import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/** M7.4a custom fields against a live engine: define a field, enter it on an invoice, reopen. Invented names. */
test('custom fields: add a text field for invoices, enter a value, reopen and see it', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const { headers } = await newCompany(request, page);
  const customer = await request.post('/api/customers', {
    headers,
    data: { display_name: 'Harbor Kite Club', customer_type: 'business', currency_code: 'USD' },
  });
  expect(customer.ok(), await customer.text()).toBe(true);
  const customerId = (await customer.json()).id;
  const accounts = (await (await request.get('/api/accounts?structure=flat', { headers })).json())
    .accounts as {
    id: number;
    name: string;
  }[];
  const income = accounts.find((a) => a.name === 'Sales of Product Income') ?? accounts[0]!;
  const item = await request.post('/api/items', {
    headers,
    data: {
      name: 'Kite repair',
      type: 'service',
      sellable: true,
      sell_price: 80,
      sell_account_id: income.id,
    },
  });
  expect(item.ok(), await item.text()).toBe(true);

  await page.goto('/settings/custom-fields');
  await page.getByRole('button', { name: 'Add field' }).click();
  await page.getByLabel('Name').fill('Job ticket');
  await page.getByRole('checkbox', { name: 'Invoices' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'Job ticket' })).toBeVisible();

  await page.goto(`/invoices/new?customerId=${customerId}`);
  const box = page.getByRole('combobox', { name: 'Product or service, line 1' });
  await box.click();
  await box.fill('Kite repair');
  await page
    .getByRole('option', { name: /^Kite repair/ })
    .first()
    .click();
  await page.getByLabel('Job ticket', { exact: true }).fill('JT-4410');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceId = page.url().split('/').pop()!;

  await page.reload();
  await expect(page.getByLabel('Job ticket', { exact: true })).toHaveValue('JT-4410');
  const values = await (
    await request.get(`/api/ob/custom-field-values/SaleInvoice/${invoiceId}`, { headers })
  ).json();
  expect(values.fields.find((f: { name: string }) => f.name === 'Job ticket').value).toBe('JT-4410');
});
