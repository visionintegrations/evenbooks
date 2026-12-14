import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
test('vendors: create with opening balance, edit, transactions, make payment, inactive', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const findVendor = async (inactive = false) => {
    const res = await request.get(`/api/vendors?page_size=50${inactive ? '&inactive_mode=true' : ''}`, {
      headers,
    });
    const list: { id: number; display_name: string }[] = (await res.json()).data;
    return list.find((v) => v.display_name === 'Pine Ridge Supply LLC');
  };

  // New vendor from the list: display name follows the company name; opening balance on create.
  await page.goto('/vendors');
  await expect(page.getByText('No vendors yet. Choose New vendor to add one.')).toBeVisible();
  await page.getByRole('button', { name: 'New vendor' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Enter a vendor display name')).toBeVisible();
  await page.locator('#vend-first').fill('Ana');
  await page.locator('#vend-last').fill('Ruiz');
  await page.locator('#vend-company').fill('Pine Ridge Supply LLC');
  await expect(page.locator('#vend-display')).toHaveValue('Pine Ridge Supply LLC');
  await page.locator('#vend-email').fill('ap@pineridge.example');
  await page.locator('#vend-phone').fill('555-0100');
  await page.locator('#vend-city').fill('Springfield');
  await page.locator('#vend-account-no').fill('ACCT-77');
  await expect(page.locator('#vend-terms')).toBeDisabled();
  await page.locator('#vend-opening').fill('250');
  await page.locator('#vend-opening-at').fill('2026-12-01');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Vendor “Pine Ridge Supply LLC” saved\.$/)).toBeVisible();
  await expect(page).toHaveURL(/\/vendors\/\d+$/);
  await expect(page.getByRole('heading', { name: 'Pine Ridge Supply LLC' })).toBeVisible();
  await expect(page.getByText('$250.00').first()).toBeVisible();

  const created = await findVendor();
  expect(created).toBeTruthy();
  const detail = await (await request.get(`/api/vendors/${created!.id}`, { headers })).json();
  expect(detail).toMatchObject({
    first_name: 'Ana',
    company_name: 'Pine Ridge Supply LLC',
    email: 'ap@pineridge.example',
    code: 'ACCT-77',
    billing_address_city: 'Springfield',
    opening_balance: 250,
  });

  // Edit: the opening balance is create-only; the phone changes.
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#vend-opening')).toHaveCount(0);
  await page.locator('#vend-phone').fill('555-0199');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Vendor “Pine Ridge Supply LLC” saved\.$/).first()).toBeVisible();
  await expect
    .poll(
      async () => (await (await request.get(`/api/vendors/${created!.id}`, { headers })).json()).work_phone,
    )
    .toBe('555-0199');

  // An overdue bill (via the API) shows in the Transaction list and the balances.
  const accounts: { id: number; slug: string }[] = (
    await (await request.get('/api/accounts?structure=flat', { headers })).json()
  ).accounts;
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const bill = await request.post('/api/bills', {
    headers,
    data: {
      vendor_id: created!.id,
      bill_date: '2026-11-01',
      due_date: '2026-11-15',
      bill_number: 'PR-100',
      open: true,
      entries: [{ index: 1, cost_account_id: office.id, description: 'Shelving', quantity: 1, rate: 400 }],
    },
  });
  expect(bill.ok()).toBe(true);
  await page.reload();
  const txn = page
    .getByRole('table', { name: 'Transactions' })
    .getByRole('row')
    .filter({ hasText: 'PR-100' });
  await expect(txn).toContainText('Overdue');
  await expect(txn).toContainText('$400.00');
  await expect(page.getByText('$650.00').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Vendor details' }).click();
  await expect(page.getByText('ACCT-77')).toBeVisible();

  // The list: money bar, Make payment pre-ticks the vendor's bills.
  await page.goto('/vendors');
  const row = page.getByRole('row').filter({ hasText: 'Pine Ridge Supply LLC' });
  await expect(row).toContainText('$650.00');
  await expect(page.getByRole('group', { name: 'Money bar' })).toContainText('1 OVERDUE');
  await row.getByRole('link', { name: 'Make payment' }).click();
  await expect(page).toHaveURL(/\/pay-bills\?vendorId=/);
  await expect(page.getByLabel('Payment for bill PR-100')).toHaveValue('400.00');

  // Make inactive from the row menu: it leaves the Active view and the engine lists it as inactive.
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'More actions for Pine Ridge Supply LLC' }).click();
  await page.getByRole('menuitem', { name: 'Make inactive' }).click();
  await expect(page.getByText(/^Pine Ridge Supply LLC is now inactive\.$/)).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Pine Ridge Supply LLC' })).toHaveCount(0);
  await page.getByLabel('Status').selectOption('inactive');
  await expect(page.getByRole('row').filter({ hasText: 'Pine Ridge Supply LLC' })).toBeVisible();
  expect(await findVendor()).toBeUndefined();
  expect(await findVendor(true)).toBeTruthy();
});
