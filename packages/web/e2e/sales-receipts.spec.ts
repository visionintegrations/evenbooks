import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/**
 * P4c sales receipts against the engine (design/p4-credits-paid-at-sale.md, PR3): a taxed receipt with a Class to
 * Undeposited Funds is listed in All sales and waits for a bank deposit; voiding it takes it out of both. A receipt
 * already in a deposit refuses the void with a readable message. Invented names only.
 */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label, exact: true });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

async function seed(request: APIRequestContext, headers: Record<string, string>) {
  const ok = async (res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) => {
    expect(res.ok(), `${what}: ${await res.text()}`).toBe(true);
    const body = await res.json();
    return body.data ?? body;
  };
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
  }[];
  const incomeId = flat.find((a) => a.slug === 'sales-of-service-income')!.id;
  const undepositedId = flat.find((a) => a.slug === 'undeposited-funds')!.id;
  const rate = await ok(
    await request.post('/api/tax-rates', { headers, data: { name: 'Bay tax', code: 'BAY', rate: 8 } }),
    'tax rate',
  );
  await request.put(`/api/tax-rates/${rate.id}/activate`, { headers });
  const item = await ok(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Sail lesson',
        type: 'service',
        sellable: true,
        sell_price: 100,
        sell_account_id: incomeId,
      },
    }),
    'item',
  );
  const customer = await ok(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'individual', display_name: 'Marlow Sailing Club', currency_code: 'USD' },
    }),
    'customer',
  );
  await ok(
    await request.put('/api/ob/dimensions/settings', { headers, data: { trackClasses: true } }),
    'classes on',
  );
  const klass = await ok(
    await request.post('/api/ob/classes', { headers, data: { name: 'Lessons' } }),
    'class',
  );
  return { ok, rate, item, customer, klass, undepositedId };
}

test('sales receipt: taxed with a Class to Undeposited Funds, listed, waiting to deposit, then voided', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const { ok, rate, item, customer, klass, undepositedId } = await seed(request, headers);

  await page.goto('/sales-receipts/new');
  await pick(page, 'Customer', 'Marlow Sailing Club');
  await pick(page, 'Product or service, line 1', 'Sail lesson');
  const taxable = page.getByLabel('Taxable, line 1');
  if (!(await taxable.isChecked())) await taxable.check();
  await page.getByLabel('Sales tax rate').selectOption(String(rate.id));
  await page.getByLabel('Payment method').selectOption('cash');
  await page.getByLabel('Class').selectOption(String(klass.id));
  await expect(page.getByLabel('Deposit to')).toHaveValue(String(undepositedId));
  await expect(page.getByLabel('Totals')).toContainText('$108.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/Sales receipt .* saved\./)).toBeVisible();

  // The engine posted it closed, with the tax line and the Class tag; the payment method is stored beside it.
  const list = await ok(await request.get('/api/sale-receipts?page=1&page_size=10', { headers }), 'receipts');
  const receipt = (Array.isArray(list) ? list : list.data)[0];
  expect(Number(receipt.total)).toBe(108);
  const detail = await ok(await request.get(`/api/sale-receipts/${receipt.id}`, { headers }), 'receipt');
  expect(detail.entries[0].tax_rate_id).toBe(rate.id);
  expect(JSON.stringify(detail.entries[0].tracking_categories ?? [])).toContain(String(klass.id));
  const details = await ok(
    await request.get(`/api/ob/payment-details/sale_receipt/${receipt.id}`, { headers }),
    'payment details',
  );
  expect(details.payment_method).toBe('cash');

  // All sales lists it; the bank deposit form has it waiting.
  await page.goto('/sales/all');
  const row = page.getByRole('row', { name: /Sales Receipt.*Marlow Sailing Club/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('$108.00');
  await page.goto('/bank-deposits/new');
  const waiting = page.getByRole('table', { name: 'Payments waiting to be deposited' });
  await expect(waiting.getByRole('row', { name: /Marlow Sailing Club/ })).toBeVisible();

  // Open it from All sales and void it.
  await page.goto('/sales/all');
  await page.getByRole('row', { name: /Sales Receipt.*Marlow Sailing Club/ }).click();
  await expect(page).toHaveURL(new RegExp(`/sales-receipts/${receipt.id}$`));
  await expect(page.getByText('To change a saved sales receipt, void it and enter it again.')).toBeVisible();
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByLabel('Reason (optional)').fill('Rang up twice');
  await page.getByRole('button', { name: 'Void sales receipt' }).click();
  // The header's Voided badge (scoped: a toast or list text can't make a second match).
  await expect(
    page.getByRole('heading', { level: 1 }).locator('..').getByText('Voided', { exact: true }),
  ).toBeVisible();

  await page.goto('/bank-deposits/new');
  await expect(page.getByText('Nothing is waiting to be deposited.')).toBeVisible();
  await page.goto('/sales/all');
  await expect(page.getByRole('row', { name: /Sales Receipt.*Marlow Sailing Club/ })).toContainText('Voided');

  // A receipt already in a bank deposit refuses the void and says why.
  const today = todayIso();
  const second = await ok(
    await request.post('/api/sale-receipts', {
      headers,
      data: {
        customer_id: customer.id,
        deposit_account_id: undepositedId,
        receipt_date: today,
        closed: true,
        entries: [{ index: 1, item_id: item.id, quantity: 1, rate: 40 }],
      },
    }),
    'second receipt',
  );
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
  }[];
  const bankId = flat.find((a) => a.slug === 'bank-account')!.id;
  await ok(
    await request.post('/api/ob/bank-deposits', {
      headers,
      data: {
        depositAccountId: bankId,
        depositDate: today,
        items: [{ type: 'sale_receipt', id: second.id }],
        lines: [],
      },
    }),
    'deposit',
  );
  await page.goto(`/sales-receipts/${second.id}`);
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void sales receipt' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /bank deposit/ })).toBeVisible();
});
