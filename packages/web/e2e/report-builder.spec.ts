import { expect, test, type Page } from '@playwright/test';

/**
 * M7.4d custom report builder on the sample data ("Explore with sample data"): no engine needed. The sample keeps
 * saved reports in memory, so the test moves between screens with in-app links rather than reloading the page.
 * The engine side (tie-outs, row cap, sharing) is covered by `packages/server/test/ob-report-builder.e2e-spec.ts`.
 */
async function sampleSession(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Explore with sample data/ }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

const columnNames = (page: Page) => page.getByTestId('rb-column').allInnerTexts();

test('report builder: build, save into a group, reopen, export and drill to an invoice', async ({ page }) => {
  await sampleSession(page);
  await page.goto('/reports');
  await page.getByRole('tab', { name: 'Custom reports' }).click();
  await page.getByRole('link', { name: 'Create new report' }).click();
  await expect(page).toHaveURL(/\/reports\/builder$/);
  await expect(page.getByRole('heading', { name: 'Create new report' })).toBeVisible();

  // Columns: drop Memo/Description, bring Amount up by one (button) and Num to the front (drag).
  await page.getByRole('button', { name: 'Remove column Memo/Description' }).click();
  await page.getByRole('button', { name: 'Move Amount up' }).click();
  expect((await columnNames(page)).map((t) => t.trim())).toEqual([
    'Date',
    'Transaction type',
    'Num',
    'Name',
    'Amount',
    'Account',
  ]);
  await page
    .getByTestId('rb-column')
    .filter({ hasText: 'Num' })
    .dragTo(page.getByTestId('rb-column').first());
  await expect(page.getByTestId('rb-column').first()).toHaveText('Num');

  // Filter chip, then group by transaction type with subtotals.
  await page.getByLabel('Filter field').selectOption('account_type');
  await page.getByLabel('Filter condition').selectOption('eq');
  await page.getByLabel('Filter value').selectOption('income');
  await page.getByRole('button', { name: 'Add filter' }).click();
  await expect(page.getByRole('list', { name: 'Filters' })).toContainText('Account type');
  await page.getByLabel('Group by', { exact: true }).selectOption('transaction_type');
  const preview = page.getByTestId('rb-preview');
  await expect(preview).toContainText('Total for Invoice');
  await expect(preview).toContainText('750.00');
  await expect(preview).not.toContainText('Mill Street Supply');

  // Save into a new group, private to me.
  await page.getByLabel('Report title').fill('Invoices by type');
  await page.getByRole('button', { name: 'Save customization' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save report customizations' });
  await expect(dialog.getByLabel('Custom report name')).toHaveValue('Invoices by type');
  await dialog.getByLabel('Add this report to a group').selectOption('new');
  await dialog.getByLabel('New group name').fill('Quarter close');
  await dialog.getByLabel('Share with').selectOption('none');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Invoices by type saved.')).toBeVisible();
  await expect(page).toHaveURL(/\/reports\/builder\?id=\d+$/);

  // Reopen from the Custom reports tab: the group and "only me" show, and the spec comes back.
  await page.getByRole('link', { name: 'Back to report list' }).click();
  await page.getByRole('tab', { name: 'Custom reports' }).click();
  const row = page.getByRole('row').filter({ hasText: 'Invoices by type' });
  await expect(row).toContainText('Custom report');
  await expect(row).toContainText('Quarter close');
  await expect(row).toContainText('(only me)');
  await row.getByRole('link', { name: 'Invoices by type' }).click();
  await expect(page.getByRole('heading', { name: 'Invoices by type' })).toBeVisible();
  await expect(page.getByTestId('rb-column').first()).toHaveText('Num');
  await expect(page.getByLabel('Group by', { exact: true })).toHaveValue('transaction_type');
  await expect(preview).toContainText('Total for Invoice');

  // Export (sample data exports CSV).
  const download = page.waitForEvent('download');
  await page.getByLabel('Export').selectOption('csv');
  expect((await download).suggestedFilename()).toBe('Invoices by type.csv');

  // Drill from a line to its invoice.
  await preview.getByRole('row').filter({ hasText: 'Avery Chen' }).getByRole('link').click();
  await expect(page).toHaveURL(/\/invoices\/inv1030$/);
});
