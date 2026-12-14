import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M7.4c budgets against a live engine: add a budget, type amounts into the grid, save, then Budget vs. Actuals
 * shows the saved amounts next to the actuals. Invented names only.
 */
const YEAR = String(new Date().getFullYear());

// Grid cells are labelled "<account number> <name>, <period>" (the number only when the account has one).
const cellName = (account: string, period: string) => new RegExp(`^(?:\\S+ )?${account}, ${period}`);
const row = (page: Page, name: string | RegExp) => page.getByRole('row').filter({ hasText: name }).first();

test('new budget → enter cells → save → Budget vs. Actuals shows them', async ({ page, request }) => {
  test.setTimeout(300_000); // the org build alone can take minutes on a busy stack
  const { headers } = await newCompany(request, page);
  const call = async (method: 'post' | 'get', url: string, data?: object) => {
    const res = await request[method](url, { headers, ...(data ? { data } : {}) });
    expect(res.ok(), `${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const raw = await call('get', '/api/accounts?structure=flat');
  const accounts: { id: number; slug: string; name: string }[] = raw.accounts;
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;
  // One actual: 50.00 of office expenses in January.
  await call('post', '/api/expenses', {
    paymentDate: `${YEAR}-01-15`,
    paymentAccountId: bank.id,
    publish: true,
    categories: [{ index: 1, expenseAccountId: office.id, amount: 50 }],
  });

  // Add budget: Name, Fiscal year, Interval, Pre-fill, Subdivide by.
  await page.goto('/budgets');
  await page.getByRole('button', { name: 'Add budget' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add budget' });
  await drawer.getByLabel('Name').fill('Garden studio plan');
  await drawer.getByLabel('Fiscal year').selectOption(YEAR);
  await drawer.getByLabel('Interval').selectOption('month');
  await drawer.getByLabel('Subdivide by').selectOption('none');
  await drawer.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/\/budgets\/\d+/);
  await expect(page.getByRole('heading', { name: 'Garden studio plan' })).toBeVisible();

  // Keyboard entry: January, Tab to February.
  const jan = page.getByRole('textbox', { name: cellName(office.name, 'Jan') }).first();
  await jan.click();
  await jan.fill('120');
  await page.keyboard.press('Tab');
  const feb = page.getByRole('textbox', { name: cellName(office.name, 'Feb') }).first();
  await expect(feb).toBeFocused();
  await feb.fill('30');
  await page.keyboard.press('Enter');
  await expect(row(page, office.name)).toContainText('150.00');
  await expect(page.getByText('2 unsaved changes')).toBeVisible();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Budget “Garden studio plan” saved.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

  // The saved grid comes back from the engine with the same amounts.
  await page.reload();
  await expect(page.getByRole('textbox', { name: cellName(office.name, 'Jan') }).first()).toHaveValue(
    '120.00',
  );

  // Budget vs. Actuals for this budget: budget 150.00, actual 50.00, 100.00 under budget.
  await page.getByRole('link', { name: 'Run budget vs. actuals' }).click();
  await expect(page.getByRole('heading', { name: 'Budget vs. Actuals' })).toBeVisible();
  await expect(page.getByLabel('Budget', { exact: true })).toHaveValue(/\d+/);
  const officeRow = row(page, office.name);
  await expect(officeRow).toContainText('150.00');
  await expect(officeRow).toContainText('50.00');
  await expect(officeRow).toContainText('-100.00');

  // By month: January shows its own budget.
  await page.getByLabel('Display columns by').selectOption('months');
  await expect(page.getByRole('columnheader', { name: /Jan.* Budget/ }).first()).toBeVisible();
  await expect(row(page, office.name)).toContainText('120.00');

  // Budget Overview lists the same budget amounts.
  await page.goto('/reports/budget-overview');
  await expect(row(page, office.name)).toContainText('150.00');
});
