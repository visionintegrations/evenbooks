import { expect, test, type APIRequestContext } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
const iso = (offsetDays: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Router search ids may be JSON-encoded ("1"); compare the decoded value. */
const searchId = (url: string, key: string) => {
  const v = new URL(url).searchParams.get(key) ?? '';
  return v.startsWith('"') ? JSON.parse(v) : v;
};

async function post(request: APIRequestContext, headers: Record<string, string>, url: string, data: unknown) {
  const res = await request.post(url, { headers, data });
  if (!res.ok()) throw new Error(`${url}: ${res.status()} ${await res.text()}`);
  return res.json();
}

test('sales and expense transaction lists: rows, filters, actions', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const accounts: { id: number; slug: string }[] = (
    await (await request.get('/api/accounts?structure=flat', { headers })).json()
  ).accounts;
  const acc = (slug: string) => accounts.find((a) => a.slug === slug)!.id;

  // Sales: two customers, three invoices (overdue, open, paid by a payment).
  const cove = await post(request, headers, '/api/customers', {
    customer_type: 'business',
    display_name: 'Cove Kite Shop',
    currency_code: 'USD',
  });
  const dune = await post(request, headers, '/api/customers', {
    customer_type: 'business',
    display_name: 'Dune Bakery',
    currency_code: 'USD',
  });
  const item = await post(request, headers, '/api/items', {
    name: 'Kite repair',
    type: 'service',
    sellable: true,
    sell_price: 100,
    sell_account_id: acc('sales-of-service-income'),
  });
  const invoice = (customerId: number, no: string, date: string, due: string, rate: number) =>
    post(request, headers, '/api/sale-invoices', {
      customer_id: customerId,
      invoice_date: date,
      due_date: due,
      invoice_no: no,
      delivered: true,
      entries: [{ index: 1, item_id: item.id, quantity: 1, rate }],
    });
  await invoice(cove.id, 'T-101', iso(-40), iso(-10), 300);
  const openInv = await invoice(cove.id, 'T-102', iso(-2), iso(28), 200);
  const paidInv = await invoice(dune.id, 'T-103', iso(-5), iso(25), 150);
  await post(request, headers, '/api/payments-received', {
    customer_id: dune.id,
    payment_date: iso(-1),
    amount: 150,
    deposit_account_id: acc('undeposited-funds'),
    entries: [{ invoice_id: paidInv.id, payment_amount: 150 }],
  });

  // Purchases: a vendor, an expense, a bill and a partial bill payment.
  const vendor = await post(request, headers, '/api/vendors', {
    display_name: 'Harbor Paper Supply',
    currency_code: 'USD',
  });
  await post(request, headers, '/api/expenses', {
    payment_date: iso(-3),
    payment_account_id: acc('bank-account'),
    payee_id: vendor.id,
    reference_no: 'R-77',
    publish: true,
    categories: [{ index: 1, expense_account_id: acc('office-expenses'), amount: 45 }],
  });
  const billRes = await post(request, headers, '/api/bills', {
    vendor_id: vendor.id,
    bill_date: iso(-6),
    due_date: iso(24),
    bill_number: 'HB-9',
    open: true,
    entries: [{ index: 1, cost_account_id: acc('rent'), description: 'Rent', quantity: 1, rate: 400 }],
  });
  const bills = (await (await request.get('/api/bills?page_size=10', { headers })).json()).data;
  const billId = billRes.id ?? bills[0].id;
  await post(request, headers, '/api/bill-payments', {
    vendor_id: vendor.id,
    payment_account_id: acc('bank-account'),
    payment_date: iso(-1),
    amount: 100,
    entries: [{ bill_id: billId, payment_amount: 100 }],
  });

  // All sales: every row, money bar, filters.
  await page.goto('/sales/all');
  await expect(page.getByRole('heading', { name: /^Sales transactions/ })).toBeVisible();
  const table = page.getByRole('table', { name: 'Sales transactions' });
  await expect(table.locator('tbody').getByRole('row')).toHaveCount(4); // 3 invoices + 1 payment
  const bar = page.getByRole('group', { name: 'Money bar' });
  await expect(bar.getByRole('button', { name: /1 OVERDUE/ })).toContainText('$300');
  await expect(bar.getByRole('button', { name: /1 OPEN INVOICES/ })).toContainText('$200');
  await expect(bar.getByRole('button', { name: /1 PAID/ })).toContainText('$150');

  await bar.getByRole('button', { name: /1 OVERDUE/ }).click();
  await expect(table.locator('tbody').getByRole('row')).toHaveCount(1);
  await expect(table.locator('tbody').getByRole('row').nth(0)).toContainText('T-101');
  await bar.getByRole('button', { name: /1 OVERDUE/ }).click();

  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'Invoices' });
  await expect(table.locator('tbody').getByRole('row')).toHaveCount(3);
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Paid' });
  await expect(table.locator('tbody').getByRole('row')).toHaveCount(1);
  await expect(table.locator('tbody').getByRole('row').nth(0)).toContainText('T-103');
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Open' });
  await expect(table.locator('tbody').getByRole('row')).toHaveCount(1);
  await expect(table.locator('tbody').getByRole('row').nth(0)).toContainText('T-102');
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'All' });
  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'All transactions' });
  await page.getByLabel('Customer', { exact: true }).selectOption({ label: 'Dune Bakery' });
  await expect(table.locator('tbody').getByRole('row')).toHaveCount(2); // T-103 and its payment
  await expect(table.locator('tbody').getByRole('row').filter({ hasText: 'Payment' })).toContainText(
    '$150.00',
  );
  await page.getByLabel('Customer', { exact: true }).selectOption({ label: 'All' });

  // Receive payment on the open invoice carries the customer and invoice.
  await table
    .locator('tbody')
    .getByRole('row')
    .filter({ hasText: 'T-102' })
    .getByRole('link', { name: 'Receive payment' })
    .click();
  await expect(page).toHaveURL(/\/receive-payment\?/);
  expect(searchId(page.url(), 'customerId')).toBe(String(cove.id));
  expect(searchId(page.url(), 'invoiceId')).toBe(String(openInv.id));

  // Expense transactions: expense, bill and bill payment.
  await page.goto('/expenses');
  const exp = page.getByRole('table', { name: 'Expense transactions' });
  await expect(exp.locator('tbody').getByRole('row')).toHaveCount(3);
  await expect(exp.locator('tbody').getByRole('row').filter({ hasText: 'R-77' })).toContainText(
    'Office expenses',
  );
  await expect(exp.locator('tbody').getByRole('row').filter({ hasText: 'Bill Payment' })).toContainText(
    '$100.00',
  );
  const billRow = exp.locator('tbody').getByRole('row').filter({ hasText: 'HB-9' });
  await expect(billRow).toContainText('Partially paid');
  await expect(billRow).toContainText('$300.00 open');

  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'Bills' });
  await expect(exp.locator('tbody').getByRole('row')).toHaveCount(1);
  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'Bill payments' });
  await expect(exp.locator('tbody').getByRole('row')).toHaveCount(1);
  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'All transactions' });
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Open' });
  await expect(exp.locator('tbody').getByRole('row')).toHaveCount(1);
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'All' });

  await billRow.getByRole('link', { name: 'Make payment' }).click();
  await expect(page).toHaveURL(/\/pay-bills\?/);
  expect(searchId(page.url(), 'billId')).toBe(String(billId));
});
