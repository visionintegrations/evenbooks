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

test('expense and check post to the engine', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const vendor = await (
    await request.post('/api/vendors', { headers, data: { display_name: 'Harbor Paper Supply' } })
  ).json();
  const raw = await (await request.get('/api/accounts?structure=flat', { headers })).json();
  const accounts: { id: number; name: string; slug: string; amount: number | null }[] = raw.accounts;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;

  // Expense from the list's New transaction menu: validation, then two category lines (one with QuickMath).
  await page.goto('/expenses');
  await expect(page.getByText('No expenses yet')).toBeVisible();
  await page.getByRole('button', { name: 'New transaction' }).click();
  await page.getByRole('menuitem', { name: 'Expense' }).click();
  await expect(page.locator('#exp-account option:checked')).toHaveText('Bank Account');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText('Add at least one category or item line')).toBeVisible();
  await pick(page, 'Payee', 'Harbor Paper');
  await pick(page, 'Category, line 1', 'Office expenses');
  await page.getByLabel('Description, line 1').fill('Copy paper');
  await page.getByLabel('Amount, line 1').fill('100+20.455');
  await page.getByLabel('Amount, line 1').blur();
  await expect(page.getByLabel('Amount, line 1')).toHaveValue('120.46');
  await pick(page, 'Category, line 2', 'Bank Fees');
  await page.getByLabel('Amount, line 2').fill('4.5');
  await page.locator('#exp-ref').fill('R-77');
  await page.locator('#exp-memo').fill('December supplies');
  await expect(page.getByText('$124.96').first()).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Expense of \$124\.96 saved\.$/)).toBeVisible();

  // Check: bank account only, check no.
  await page.goto('/checks/new');
  await expect(page.getByRole('heading', { name: 'Check' })).toBeVisible();
  await expect(page.getByText('Check no.')).toBeVisible();
  await pick(page, 'Payee', 'Harbor Paper');
  await pick(page, 'Category, line 1', 'Rent');
  await page.getByLabel('Amount, line 1').fill('1500');
  await page.locator('#exp-ref').fill('1001');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Check 1001 of \$1,500\.00 saved\.$/)).toBeVisible();

  // The engine agrees: amounts, lines, payee, and the bank balance fell by both.
  const list = (await (await request.get('/api/expenses?page_size=10', { headers })).json()).data;
  expect(list).toHaveLength(2);
  const exp = list.find((e: { reference_no: string }) => e.reference_no === 'R-77');
  expect(exp.total_amount).toBe(124.96);
  expect(exp.payee_id).toBe(vendor.id);
  expect(exp.description).toBe('December supplies');
  expect(exp.categories.map((c: { amount: number }) => c.amount).sort()).toEqual([120.46, 4.5]);
  expect(exp.payment_account_id).toBe(bank.id);
  const chk = list.find((e: { reference_no: string }) => e.reference_no === '1001');
  expect(chk.total_amount).toBe(1500);
  const after = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts;
  expect(after.find((a: { id: number }) => a.id === bank.id).amount).toBeCloseTo(-1624.96, 3);

  // List and edit round trip.
  await page.goto('/expenses');
  const row = page.getByRole('row').filter({ hasText: 'R-77' });
  await expect(row).toContainText('-Split-');
  await expect(row).toContainText('$124.96');
  await row.getByRole('link', { name: 'View/Edit' }).click();
  await expect(page.getByLabel('Amount, line 1')).toHaveValue('120.46');
  await page.getByLabel('Amount, line 2').fill('5.5');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Expense of \$125\.96 saved\.$/)).toBeVisible();
  const edited = await (await request.get(`/api/expenses/${exp.id}`, { headers })).json();
  expect(edited.total_amount).toBe(125.96);
});
