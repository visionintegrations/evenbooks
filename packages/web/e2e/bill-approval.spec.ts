import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/** M7.4b bill approvals. Invented names only. Needs an engine with the bill approvals module. */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('a bill over the threshold waits for approval, then posts and can be paid', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const put = await request.put('/api/ob/bill-approvals/settings', {
    headers,
    // One user here, so the org allows self-approval for this test.
    data: { enabled: true, threshold: '1000.00', allow_self_approval: true },
  });
  test.skip(put.status() === 404, 'engine without the bill approvals module');
  expect(put.ok(), await put.text()).toBeTruthy();
  await request.post('/api/vendors', { headers, data: { display_name: 'Harbor Tent Rentals' } });

  // Settings -> Expenses shows the Bill approval section.
  await page.goto('/settings?tab=expenses');
  await expect(page.getByRole('region', { name: 'Bill approval' })).toContainText('$1,000.00');

  // Enter a bill over the threshold: the primary button submits it for approval.
  await page.goto('/bills/new');
  await pick(page, 'Vendor', 'Harbor Tent');
  await page.locator('#bill-no').fill('HT-500');
  await pick(page, 'Category, line 1', 'Rent');
  await page.getByLabel('Amount, line 1').fill('2500');
  await page.getByLabel('Amount, line 1').blur();
  await page.getByRole('button', { name: 'Save and submit for approval' }).click();
  await expect(
    page.getByText(/^Bill HT-500 of \$2,500\.00 saved and submitted for approval\.$/),
  ).toBeVisible();

  // Pending: nothing posted; the list shows the chip and the "Bills to approve" filter.
  const bills = (await (await request.get('/api/bills?page_size=10', { headers })).json()).data;
  const bill = bills.find((b: { bill_number: string }) => b.bill_number === 'HT-500');
  expect(bill.opened_at ?? null).toBeNull();
  await page.goto('/bills');
  await expect(page.getByRole('row').filter({ hasText: 'HT-500' })).toContainText('Pending approval');
  await page.getByRole('button', { name: 'Bills to approve (1)' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'HT-500' })).toBeVisible();

  // Not in Pay bills until approved.
  await page.goto('/pay-bills');
  await expect(page.getByLabel('Pay bill HT-500')).toHaveCount(0);

  // The approver approves on the bill: it posts and appears in Pay bills.
  await page.goto(`/bills/${bill.id}`);
  const panel = page.getByRole('region', { name: 'Approval' });
  await expect(panel).toContainText('Pending approval');
  await panel.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Bill approved and posted.')).toBeVisible();
  await expect(panel).toContainText('Approved');
  const after = await (await request.get(`/api/bills/${bill.id}`, { headers })).json();
  expect(after.opened_at).toBeTruthy();
  await page.goto('/pay-bills');
  await expect(page.getByLabel('Pay bill HT-500')).toBeVisible();
});
