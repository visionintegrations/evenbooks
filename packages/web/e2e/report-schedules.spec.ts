import { expect, test, type Page } from '@playwright/test';

/**
 * Report email schedules (M7.4e) on the sample data ("Explore with sample data"): no engine and no email.
 * The engine wire is pinned by `src/features/report-schedules/logic.test.ts`; the engine's own e2e covers sending.
 */
async function sampleSession(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Explore with sample data/ }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('report schedules: create from a report, list, pause/resume, recipient refused', async ({ page }) => {
  await sampleSession(page);
  await page.goto('/reports/profit-and-loss');
  await page.getByRole('button', { name: 'Schedule email' }).click();
  await expect(page).toHaveURL(/\/reports\/schedules\/new/);
  await expect(page.getByRole('heading', { name: 'Set email schedule' })).toBeVisible();

  await page.getByLabel('Custom report name').fill('Weekly P&L for partners');
  await page.getByLabel('Report period').selectOption('last_week');
  await page.getByLabel('Repeat').selectOption('weekly');
  await page.getByLabel('On', { exact: true }).selectOption('1');

  // An address outside the company and the allow-list is refused inline.
  const to = page.getByLabel('To', { exact: true });
  await to.fill('someone@elsewhere.example');
  await page.getByRole('button', { name: 'Add' }).first().click();
  await expect(page.getByRole('alert')).toContainText('isn’t an allowed domain');

  await to.fill('jordan.blake@example.com');
  await page.getByRole('button', { name: 'Add' }).first().click();
  await expect(page.getByRole('list', { name: 'To recipients' })).toContainText('Jordan Blake');
  await page.getByLabel('Cc', { exact: true }).fill('books@tallyandco.example');
  await page.getByRole('button', { name: 'Add' }).nth(1).click();
  await page.getByRole('checkbox', { name: 'Excel (XLSX) attachment' }).click();
  await page.getByRole('button', { name: 'Save schedule' }).click();

  await expect(page).toHaveURL(/\/reports\/schedules$/);
  const table = page.getByRole('table', { name: 'Report email schedules' });
  const row = table.getByRole('row', { name: /Weekly P&L for partners/ });
  await expect(row).toContainText('Every week on Monday');
  await expect(row).toContainText('On');

  await row.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Pause' }).click();
  await expect(row).toContainText('Paused');
  await row.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(row.getByText('Paused')).toHaveCount(0);
  await expect(row).toContainText('On');

  await row.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Send to recipients now' }).click();
  await expect(row).toContainText('Sent');
  await row.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'History and attachment' }).click();
  await expect(page.getByRole('table', { name: 'Send history' })).toContainText('jordan.blake@example.com');
});
