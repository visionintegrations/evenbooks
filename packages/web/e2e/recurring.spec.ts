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

test('make a bill recurring, then Use, Pause, Resume and Delete it from the list', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const vendor = await request.post('/api/vendors', {
    headers,
    data: { display_name: 'Harbor View Leasing' },
  });
  expect(vendor.ok()).toBeTruthy();
  const vendorId = (await vendor.json()).id;
  const billCount = async () =>
    (await (await request.get(`/api/bills?page_size=50`, { headers })).json()).data.filter(
      (b: { vendor_id: number }) => b.vendor_id === vendorId,
    ).length;

  // Bill form: Make recurring checks the form, then saves a template without saving the bill.
  await page.goto('/bills/new');
  await page.getByRole('button', { name: 'Make recurring' }).click();
  await expect(page.getByText('Choose a vendor')).toBeVisible();
  await pick(page, 'Vendor', 'Harbor View');
  await pick(page, 'Category, line 1', 'Rent');
  await page.getByLabel('Amount, line 1').fill('1500');
  await page.getByRole('button', { name: 'Make recurring' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('#rt-name')).toHaveValue('Harbor View Leasing bill');
  await dialog.locator('#rt-name').fill('Monthly office rent');
  await dialog.locator('#rt-scheduleType').selectOption('unscheduled');
  await dialog.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByText('Recurring template “Monthly office rent” saved.')).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await billCount()).toBe(0);

  // The list shows the template; Use creates one bill now.
  await page.goto('/recurring');
  const row = page.getByRole('row').filter({ hasText: 'Monthly office rent' });
  await expect(row).toContainText('Unscheduled');
  await expect(row).toContainText('Bill');
  await expect(row).toContainText('Harbor View Leasing');
  await expect(row).toContainText('$1,500.00');
  await row.getByRole('button', { name: 'Use Monthly office rent' }).click();
  await expect(page.getByText(/^Bill dated .+ created from “Monthly office rent”\.$/)).toBeVisible();
  expect(await billCount()).toBe(1);

  // Edit schedule: make it a monthly Scheduled template, then Pause and Resume.
  await row.getByRole('button', { name: 'Edit menu for Monthly office rent' }).click();
  await page.getByRole('menuitem', { name: 'Edit schedule' }).click();
  await dialog.locator('#rt-scheduleType').selectOption('scheduled');
  await dialog.locator('#rt-daysInAdvance').fill('0');
  await dialog.getByRole('button', { name: 'Save template' }).click();
  await expect(row).toContainText('Every month');
  await row.getByRole('button', { name: 'Edit menu for Monthly office rent' }).click();
  await page.getByRole('menuitem', { name: 'Pause' }).click();
  await expect(row).toContainText('Paused');
  await row.getByRole('button', { name: 'Edit menu for Monthly office rent' }).click();
  await page.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(row).not.toContainText('Paused');

  // Delete keeps the bills the template created.
  await row.getByRole('button', { name: 'Edit menu for Monthly office rent' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(/Template “Monthly office rent” deleted\./)).toBeVisible();
  await expect(page.getByText('No recurring templates yet')).toBeVisible();
  expect(await billCount()).toBeGreaterThanOrEqual(1);
});
