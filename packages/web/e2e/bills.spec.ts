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

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test('bill with category and item lines, then pay bills across two vendors', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const raw = await (await request.get('/api/accounts?structure=flat', { headers })).json();
  const accounts: { id: number; slug: string; amount: number | null }[] = raw.accounts;
  const officeExp = accounts.find((a) => a.slug === 'office-expenses')!;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;
  const linen = await post('/api/vendors', { display_name: 'Lakeside Linen Supply' });
  const spark = await post('/api/vendors', { display_name: 'Bright Spark Electric' });
  await post('/api/items', {
    name: 'Folding chairs case',
    type: 'non-inventory',
    code: 'CHR-10',
    purchasable: true,
    cost_price: 185,
    cost_account_id: officeExp.id,
  });
  // A second open bill for another vendor, entered through the API.
  const sparkBill = await post('/api/bills', {
    vendor_id: spark.id,
    bill_date: '2026-11-01',
    due_date: '2026-11-30',
    bill_number: 'BS-200',
    open: true,
    entries: [{ index: 1, cost_account_id: officeExp.id, description: 'Wiring', quantity: 1, rate: 250.5 }],
  });

  // Bill form: terms drive the due date; a category line without a description and an item line.
  await page.goto('/bills');
  await page.getByRole('button', { name: 'New transaction' }).click();
  await page.getByRole('menuitem', { name: 'Bill', exact: true }).click();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText('Choose a vendor')).toBeVisible();
  await expect(page.getByText('Enter the bill no.')).toBeVisible();
  await pick(page, 'Vendor', 'Lakeside Linen');
  await expect(page.locator('#bill-address')).toHaveValue(/Lakeside Linen Supply/);
  await page.locator('#bill-date').fill('2026-12-01');
  await page.locator('#bill-terms').selectOption({ label: 'Net 15' });
  await expect(page.locator('#bill-due')).toHaveValue(addDays('2026-12-01', 15));
  await page.locator('#bill-no').fill('LL-1001');
  await pick(page, 'Category, line 1', 'Rent');
  await page.getByLabel('Amount, line 1').fill('200');
  await pick(page, 'Product or service, item line 1', 'Folding chairs');
  await expect(page.getByLabel('Rate, item line 1')).toHaveValue('185.00');
  await page.getByLabel('Quantity, item line 1').fill('3');
  await page.getByLabel('Rate, item line 1').fill('0.335');
  await page.getByLabel('Rate, item line 1').blur();
  // 3 × 0.335 = 1.005: shown rounded, with a warning because the engine stores it unrounded.
  await expect(page.getByLabel('Amount, item line 1')).toHaveText('1.01Fraction of a cent');
  await page.getByLabel('Rate, item line 1').fill('185');
  await expect(page.getByLabel('Amount, item line 1')).toHaveText('555.00');
  await expect(page.getByText('$755.00').first()).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Bill LL-1001 of \$755\.00 saved\.$/)).toBeVisible();

  const bills = (await (await request.get('/api/bills?page_size=10', { headers })).json()).data;
  const llBill = bills.find((b: { bill_number: string }) => b.bill_number === 'LL-1001');
  expect(llBill.total).toBe(755);
  expect(llBill.due_date).toBe(addDays('2026-12-01', 15));
  const detail = await (await request.get(`/api/bills/${llBill.id}`, { headers })).json();
  const cat = detail.entries.find((e: { item_id: number | null }) => !e.item_id);
  expect(cat.description).toBe('Rent');
  expect(cat.amount).toBe(200);
  const itemLine = detail.entries.find((e: { item_id: number | null }) => e.item_id);
  expect([itemLine.quantity, itemLine.rate, itemLine.amount]).toEqual([3, 185, 555]);

  // Bills list: the API bill is overdue; Make payment opens Pay bills with that bill ticked.
  await expect(page.getByRole('row').filter({ hasText: 'BS-200' })).toContainText(/Overdue \d+ days/);
  await page
    .getByRole('row')
    .filter({ hasText: 'BS-200' })
    .getByRole('link', { name: 'Make payment' })
    .click();
  await expect(page.getByLabel('Payment for bill BS-200')).toHaveValue('250.50');
  await expect(page.getByLabel('Payment for bill LL-1001')).toHaveValue('');
  // Pay part of the Lakeside bill as well: one payment per vendor.
  await page.getByLabel('Pay bill LL-1001').click();
  await page.getByLabel('Payment for bill LL-1001').fill('300.25');
  await page.getByLabel('Payment for bill LL-1001').blur();
  await expect(page.getByText('$550.75').first()).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^2 bill payments of \$550\.75 saved\.$/)).toBeVisible();

  // The engine agrees.
  const payments = (await (await request.get('/api/bill-payments?page_size=10', { headers })).json()).data;
  expect(payments).toHaveLength(2);
  const byVendor = Object.fromEntries(
    payments.map((p: { vendor_id: number; amount: number }) => [p.vendor_id, p.amount]),
  );
  expect(byVendor).toEqual({ [linen.id]: 300.25, [spark.id]: 250.5 });
  const ll = await (await request.get(`/api/bills/${llBill.id}`, { headers })).json();
  expect(ll.due_amount).toBe(454.75);
  const bs = await (await request.get(`/api/bills/${sparkBill.id}`, { headers })).json();
  expect(bs.due_amount).toBe(0);
  const after = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts;
  expect(after.find((a: { id: number }) => a.id === bank.id).amount).toBeCloseTo(-550.75, 3);
  const ap = after.find((a: { slug: string }) => a.slug === 'accounts-payable');
  expect(ap.amount).toBeCloseTo(755 + 250.5 - 550.75, 3);

  // Pay bills validation: nothing selected.
  await page.goto('/bills');
  await expect(page.getByRole('row').filter({ hasText: 'BS-200' })).toContainText('Paid');
  await page.getByRole('button', { name: 'Pay bills' }).click();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText('Select at least one bill to pay.')).toBeVisible();
});
