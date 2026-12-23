import { expect, test, type Page } from '@playwright/test';

/**
 * Projects, time and labor cost (M7.2b) on the sample data ("Explore with sample data"): no engine needed.
 * The engine wire is pinned by the stubbed-fetch tests in `src/data/engine/projects.test.ts`.
 */
async function sampleSession(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Explore with sample data/ }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('projects: list, new project, project page tabs and status', async ({ page }) => {
  await sampleSession(page);
  await page.goto('/projects');
  const table = page.getByRole('table', { name: 'Projects' });
  const gala = table.getByRole('row', { name: /Spring gala setup/ });
  await expect(gala).toContainText('Lakeside Community Center');
  await expect(gala).toContainText('6,120.00');
  await expect(gala).toContainText('3,740.00');

  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name *').fill('Harvest market');
  await page.getByRole('combobox', { name: 'Customer' }).click();
  await page.getByRole('option', { name: /^Cedar Hall Venue/ }).click();
  await page.getByLabel('Start date', { exact: true }).fill('2026-09-01');
  await page.getByLabel('End date', { exact: true }).fill('2026-08-01');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('The end date is before the start date.')).toBeVisible();
  await page.getByLabel('End date', { exact: true }).fill('2026-10-15');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/projects\/pr\d+$/);
  await expect(page.getByRole('heading', { name: /Harvest market/ })).toBeVisible();
  await expect(page.getByText('Cedar Hall Venue')).toBeVisible();

  await page.goto('/projects/pr1');
  await expect(page.getByRole('heading', { name: /Spring gala setup/ })).toBeVisible();
  await expect(page.getByText('$3,740.00')).toBeVisible();
  await expect(page.getByText(/not posted to the books/)).toBeVisible();
  await page.getByRole('tab', { name: 'Transactions' }).click();
  await expect(page.getByRole('table', { name: 'Transaction List' })).toContainText('Invoice');
  await page.getByRole('tab', { name: 'Time activity' }).click();
  await expect(page.getByRole('table', { name: 'Time entries' })).toContainText('Sam Ortiz');
  await page.getByRole('tab', { name: 'Project reports' }).click();
  await expect(page.getByRole('table', { name: 'Project profitability' })).toContainText('Labor cost');
  await page.getByRole('button', { name: 'More project actions' }).click();
  await page.getByRole('menuitem', { name: 'Mark as completed' }).click();
  await expect(page.getByText(/^Spring gala setup is now completed\.$/)).toBeVisible();
});

test('time: single time activity from + New with the billable summary', async ({ page }) => {
  await sampleSession(page);
  await page
    .getByRole('button', { name: /^(\+ )?New$/ })
    .first()
    .click();
  await page
    .getByRole('dialog', { name: 'Create new' })
    .getByRole('link', { name: /Single time activity/ })
    .click();
  await expect(page).toHaveURL(/\/time\/new$/);
  await page.getByRole('combobox', { name: 'Name' }).click();
  await page.getByRole('option', { name: /^Riley Brooks/ }).click();
  await page.getByRole('combobox', { name: 'Customer/Project' }).click();
  await page.getByRole('option', { name: /^Hillcrest School PTA : Graduation tent/ }).click();
  await page.getByRole('combobox', { name: 'Service' }).click();
  await page.getByRole('option', { name: /^Event setup labor/ }).click();
  await page.getByRole('checkbox', { name: 'Billable' }).click();
  await expect(page.getByLabel('Rate per hour')).toHaveValue('55.00');
  await page.getByLabel('Time *').fill('1:20');
  await expect(page.getByTestId('time-total')).toHaveText('1:20');
  // 1.33 h × 55.00 = 73.15
  await expect(page.getByTestId('time-amount')).toHaveText('$73.15');
  await page.getByLabel('Description').fill('Tent layout walk');
  await page.getByRole('button', { name: 'More save options' }).click();
  await page.getByRole('menuitem', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/time$/);
  const row = page
    .getByRole('table', { name: 'Time entries' })
    .getByRole('row', { name: /Tent layout walk/ });
  await expect(row).toContainText('1:20');
  await expect(row).toContainText('73.15');
  await expect(row).toContainText('Unbilled');
});

test('time: weekly timesheet totals and save', async ({ page }) => {
  await sampleSession(page);
  await page.goto('/time/timesheet');
  await page.getByRole('combobox', { name: 'Name' }).click();
  await page.getByRole('option', { name: /^Sam Ortiz/ }).click();
  const grid = page.getByRole('table', { name: 'Timesheet' });
  await expect(page.getByTestId('ts-week-total')).toHaveText('15:30');
  await grid.getByRole('combobox', { name: 'Customer/Project, row 2' }).click();
  await page.getByRole('option', { name: /^Hillcrest School PTA : Graduation tent/ }).click();
  const row2 = grid.getByRole('textbox', { name: /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{4}-\d\d-\d\d, row 2$/ });
  await row2.nth(3).fill('2.5');
  await row2.nth(4).fill('1h 15m');
  await expect(page.getByTestId('ts-row-total-1')).toHaveText('3:45');
  await expect(page.getByTestId('ts-day-total-3')).toHaveText('2:30');
  await expect(page.getByTestId('ts-week-total')).toHaveText('19:15');
  await row2.nth(5).fill('nope');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Row 2: enter time/)).toBeVisible();
  await row2.nth(5).fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Timesheet saved \(19:15\)\.$/)).toBeVisible();
  // Reloaded from the saved week: the new row keeps its time.
  await expect(page.getByTestId('ts-week-total')).toHaveText('19:15');
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(page.getByTestId('ts-week-total')).toHaveText('0:00');
});

test('team: employees list and cost rates', async ({ page }) => {
  await sampleSession(page);
  await page.goto('/team');
  await page.getByText('Sam Ortiz').click();
  await expect(page.getByLabel('Display name *')).toHaveValue('Sam Ortiz');
  await expect(page.getByLabel('Cost rate, row 1')).toHaveValue('28.00');
});
