import { expect, test, type Page } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/**
 * M7-3c purchase orders against a live engine: a PO with an item line and a category line, received in part on a
 * bill through the "Add to bill" drawer; the PO stays open with the item line partly received, and the Open
 * Purchase Order List shows what remains. Invented names only.
 */
test.setTimeout(300_000); // the org build alone can take minutes on a busy stack

const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('purchase order → partial receipt on a bill → stays open → open PO report lists the rest', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const call = async (method: 'post' | 'get', url: string, data?: object) => {
    const res = await request[method](url, { headers, ...(data ? { data } : {}) });
    expect(res.ok(), `${method.toUpperCase()} ${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const today = todayIso();
  const raw = await call('get', '/api/accounts?structure=flat');
  const accounts: { id: number; slug: string }[] = raw.accounts;
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const vendor = await call('post', '/api/vendors', { display_name: 'Harbor Crate Works' });
  await call('post', '/api/items', {
    name: 'Packing crates',
    type: 'non-inventory',
    code: 'CRT-1',
    purchasable: true,
    cost_price: 12.5,
    cost_account_id: office.id,
    purchase_description: 'Packing crates, pine',
  });

  // New purchase order: one category line and one item line (10 × 12.50).
  await page.goto('/purchase-orders');
  await page.getByRole('button', { name: 'New purchase order' }).first().click();
  await expect(page).toHaveURL(/\/purchase-orders\/new/);
  await pick(page, 'Vendor', 'Harbor Crate');
  await expect(page.locator('#po-address')).toHaveValue(/Harbor Crate Works/);
  await expect(page.getByLabel('Purchase Order status')).toHaveText('Open');
  await page.locator('#po-date').fill(today);
  await page.locator('#po-ship-via').fill('Freight truck');
  await pick(page, 'Category, line 1', 'Rent');
  await page.getByLabel('Description, line 1').fill('Freight in');
  await page.getByLabel('Amount, line 1').fill('40');
  await pick(page, 'Product or service, item line 1', 'Packing crates');
  await expect(page.getByLabel('Rate, item line 1')).toHaveValue('12.50');
  await page.getByLabel('Quantity, item line 1').fill('10');
  await expect(page.getByLabel('Amount, item line 1')).toHaveText('125.00');
  await page.locator('#po-message').fill('Deliver to the loading dock.');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Purchase order \S+ of \$165\.00 saved\.$/)).toBeVisible();

  const list = await call('get', `/api/ob/purchase-orders?vendor_id=${vendor.id}`);
  expect(list.data).toHaveLength(1);
  const po = list.data[0];
  expect(po.status).toBe('open');
  expect(po.total).toBe(165);
  const poNo: string = po.po_number;

  // The list shows it as Open.
  await page.goto('/purchase-orders');
  const listRow = page.locator('tbody').getByRole('row').filter({ hasText: 'Harbor Crate Works' });
  await expect(listRow).toContainText(poNo);
  await expect(listRow).toContainText('Open');
  await expect(listRow).toContainText('$165.00');

  // Bill for the vendor: receive 4 crates and the freight from the drawer.
  await page.goto(`/bills/new?vendorId=${vendor.id}`);
  await expect(page.getByText('This vendor has 1 open purchase order.')).toBeVisible();
  await page.getByRole('button', { name: 'Add to bill' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add to bill' });
  const crates = drawer.getByRole('row').filter({ hasText: 'Packing crates, pine' });
  const qty = crates.getByRole('textbox', { name: /^Quantity to receive/ });
  await expect(qty).toHaveValue('10');
  await qty.fill('4');
  await crates.getByRole('button', { name: /^Add PO / }).click();
  await expect(crates.getByRole('button', { name: /^Remove PO / })).toBeVisible();
  const freight = drawer.getByRole('row').filter({ hasText: 'Freight in' });
  await expect(freight.getByRole('textbox', { name: /^Amount to receive/ })).toHaveValue('40.00');
  await freight.getByRole('button', { name: /^Add PO / }).click();
  await page.keyboard.press('Escape');
  const added = page.getByRole('table', { name: 'Lines from purchase orders' });
  await expect(added).toContainText('$50.00');
  await expect(added).toContainText('$40.00');
  await page.locator('#bill-no').fill('HC-1');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Bill HC-1 of \$90\.00 saved\./)).toBeVisible();

  // The engine: the bill carries both lines; the PO is still open with 4 of 10 crates received.
  const bills = (await call('get', '/api/bills?page_size=10')).data;
  const bill = bills.find((b: { bill_number: string }) => b.bill_number === 'HC-1');
  expect(bill.total).toBe(90);
  const after = await call('get', `/api/ob/purchase-orders/${po.id}`);
  expect(after.status).toBe('open');
  const itemLine = after.lines.find((l: { line_type: string }) => l.line_type === 'item');
  const catLine = after.lines.find((l: { line_type: string }) => l.line_type === 'category');
  expect(itemLine.received_quantity).toBe(4);
  expect(itemLine.received).toBe(false);
  expect(catLine.received).toBe(true);

  // The PO form shows the partial receipt and the linked bill.
  await page.goto(`/purchase-orders/${po.id}`);
  await expect(page.getByLabel('Purchase Order status')).toHaveText('Open');
  await expect(page.getByRole('table', { name: 'Item details' })).toContainText('4 of 10 received');
  await expect(page.getByRole('table', { name: 'Category details' })).toContainText('Received');
  await expect(page.getByRole('region', { name: 'Linked transactions' })).toContainText('Bill HC-1');
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();

  // Expense transactions list it as a Purchase Order.
  await page.goto('/expenses');
  await expect(page.locator('tbody').getByRole('row').filter({ hasText: 'Purchase Order' })).toContainText(
    poNo,
  );

  // Open Purchase Order List: only the 6 crates still to come (6 × 12.50 = 75.00).
  await page.goto(`/reports/open-purchase-orders?period=custom&from=${today}&to=${today}`);
  const reportRow = page.locator('tbody').getByRole('row').filter({ hasText: 'Packing crates, pine' });
  await expect(reportRow).toContainText(poNo);
  await expect(reportRow).toContainText('75.00');
  await expect(page.locator('tbody').getByRole('row').filter({ hasText: 'Freight in' })).toHaveCount(0);
});
