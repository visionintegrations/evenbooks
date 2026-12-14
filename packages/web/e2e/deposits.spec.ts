import { expect, test, type Page } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/** B1 customer deposits / retainers against the engine. Invented names only. */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('retainer → apply to invoice → refund the rest; invoice Deposit field', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const raw = await (await request.get('/api/accounts', { headers })).json();
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  const item = await (
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Design workshop',
        type: 'service',
        sellable: true,
        sell_price: 1500,
        sell_account_id: income.id,
      },
    })
  ).json();
  const customer = await (
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Lakeside Studio', currency_code: 'USD' },
    })
  ).json();
  const customerId = customer.id ?? customer.data?.id;
  // Local date, the same helper the Apply dialog defaults to (a UTC date can be a day off).
  const today = todayIso();
  const invoice = await (
    await request.post('/api/sale-invoices', {
      headers,
      data: {
        customer_id: customerId,
        invoice_date: today,
        due_date: today,
        delivered: true,
        entries: [{ index: 1, item_id: item.id ?? item.data?.id, rate: 1500, quantity: 1 }],
      },
    })
  ).json();
  const invoiceId = invoice.id ?? invoice.data?.id;

  // Receive a retainer of 1,000.00 (Deposit to defaults to Undeposited Funds).
  await page.goto('/deposits');
  await expect(page.getByText('No customer deposits yet')).toBeVisible();
  await page.getByRole('button', { name: 'Receive deposit' }).first().click();
  await expect(page).toHaveURL(/\/deposits\/new$/);
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText('Enter an amount more than zero')).toBeVisible();
  await pick(page, 'Customer', 'Lakeside Studio');
  await expect(page.locator('#dep-to option:checked')).toHaveText('Undeposited Funds');
  await page.locator('#dep-ref').fill('RET-1');
  await page.locator('#dep-amount').fill('1000');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Deposit of \$1,000\.00 from Lakeside Studio saved\.$/)).toBeVisible();
  await expect(page).toHaveURL(/\/deposits$/);
  await expect(page.getByTestId('unused-deposits')).toHaveText('$1,000.00');

  // Apply 600.00 of it to the invoice (prefilled with the whole 1,000.00).
  await page.getByRole('button', { name: 'Apply to invoice' }).click();
  const field = page.getByRole('textbox', { name: /^Apply to invoice/ });
  await expect(field).toHaveValue('1,000.00');
  await field.fill('600');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText(/^\$600\.00 of the deposit applied\.$/)).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'RET-1' });
  await expect(row).toContainText('Partially applied');
  await expect(page.getByTestId('unused-deposits')).toHaveText('$400.00');

  // Refund the unused 400.00 from the bank.
  await page.getByRole('button', { name: 'More actions for deposit RET-1' }).click();
  await page.getByRole('menuitem', { name: 'Refund unused amount' }).click();
  await expect(page.locator('#refund-amount')).toHaveValue('400.00');
  await page.getByRole('button', { name: 'Record refund' }).click();
  await expect(page.getByText(/^Refund of \$400\.00 recorded\.$/)).toBeVisible();
  await expect(row).toContainText('Applied');
  await expect(page.getByTestId('unused-deposits')).toHaveText('$0.00');

  // The engine agrees: invoice due 900.00, deposit closed, liability back to zero.
  const inv = await (await request.get(`/api/sale-invoices/${invoiceId}`, { headers })).json();
  expect(Number(inv.due_amount ?? inv.data?.due_amount)).toBe(900);
  const list = await (await request.get('/api/ob/customer-deposits', { headers })).json();
  expect(list.deposits[0]).toMatchObject({ status: 'closed', applied: 600, refunded: 400, remaining: 0 });

  // Void the application from the details dialog: the 600.00 goes back to the invoice.
  await row.click();
  await page.getByRole('button', { name: 'Void application of 600.00' }).click();
  await expect(page.getByText(/^Voided\. The amount is back on the deposit\.$/)).toBeVisible();
  const inv2 = await (await request.get(`/api/sale-invoices/${invoiceId}`, { headers })).json();
  expect(Number(inv2.due_amount ?? inv2.data?.due_amount)).toBe(1500);
  await page.keyboard.press('Escape');

  // Invoice Deposit field: 1,500.00 invoice with 250.00 deposit → balance due 1,250.00.
  await page.goto(`/invoices/new?customerId=${customerId}`);
  await pick(page, 'Product or service, line 1', 'Design workshop');
  await page.getByLabel('Quantity, line 1').fill('1');
  await page.getByLabel('Quantity, line 1').blur();
  await page.getByRole('textbox', { name: 'Deposit', exact: true }).fill('250');
  await page.getByRole('textbox', { name: 'Deposit', exact: true }).blur();
  await expect(page.locator('dl').getByText('$1,250.00')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const newId = page.url().split('/').pop();
  const inv3 = await (await request.get(`/api/sale-invoices/${newId}`, { headers })).json();
  expect(Number(inv3.due_amount ?? inv3.data?.due_amount)).toBe(1250);
});
