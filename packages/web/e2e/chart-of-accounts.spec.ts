import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
test('chart of accounts: create, sub-account, edit, inactive', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const a3 = (await request.get('/api/ob/account-detail-types', { headers })).ok();
  const flat = async (inactive = false) =>
    (
      await (
        await request.get(`/api/accounts?structure=flat${inactive ? '&only_inactive=true' : ''}`, { headers })
      ).json()
    ).accounts as {
      id: number;
      name: string;
      code: string | null;
      parent_account_id: number | null;
      active: number;
      account_type: string;
      detail_type?: string;
    }[];

  await page.goto('/chart-of-accounts');
  const table = page.getByRole('table', { name: 'Chart of accounts' });
  const row = (name: string) =>
    table.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) });
  await expect(row('Bank Account')).toContainText('Bank');
  await expect(row('Accounts Payable (A/P)')).toContainText('Accounts payable (A/P)');
  if (!a3) await expect(page.getByRole('columnheader', { name: 'Detail type' })).toHaveCount(0);

  // New parent account (Expenses), with validation first.
  await page.getByRole('button', { name: 'New account' }).click();
  const dialog = page.getByRole('dialog', { name: 'New account' });
  await dialog.getByLabel('Account name').fill('Ve');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Account names need at least 3 characters')).toBeVisible();
  await dialog.getByLabel('Account name').fill('Vehicle');
  await dialog.getByLabel('Account number').fill('6300');
  await dialog.getByLabel('Account type').selectOption({ label: 'Expenses' });
  if (a3) await expect(dialog.getByLabel('Detail type')).not.toHaveValue('');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Account “Vehicle” saved.')).toBeVisible();

  // Duplicate name comes back from the engine as a field error.
  await page.getByRole('button', { name: 'New account' }).click();
  await dialog.getByLabel('Account name').fill('Vehicle');
  await dialog.getByLabel('Account type').selectOption({ label: 'Expenses' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Another account already uses this name.').first()).toBeVisible();

  // Sub-account under Vehicle: indented right after its parent.
  await dialog.getByLabel('Account name').fill('Fuel');
  await dialog.getByLabel('Nest under a parent account').click();
  await dialog.getByLabel('Parent account', { exact: true }).selectOption({ label: 'Vehicle' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Account “Fuel” saved.')).toBeVisible();
  const names = await table.locator('tbody tr td:nth-child(2)').allInnerTexts();
  const vi = names.findIndex((n) => n.trim() === 'Vehicle');
  expect(names[vi + 1]!.trim()).toBe('Fuel');

  let rows = await flat();
  const vehicle = rows.find((r) => r.name === 'Vehicle')!;
  const fuel = rows.find((r) => r.name === 'Fuel')!;
  expect(vehicle).toMatchObject({ code: '6300', account_type: 'expense', parent_account_id: null });
  expect(fuel.parent_account_id).toBe(vehicle.id);
  if (a3) expect(vehicle.detail_type).toBeTruthy();

  // Edit: rename, clear the number; the type is locked.
  await table.getByRole('button', { name: 'Edit Vehicle' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit account' });
  await expect(edit.getByLabel('Account type')).toBeDisabled();
  await edit.getByLabel('Account name').fill('Vehicles');
  await edit.getByLabel('Account number').fill('');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Account “Vehicles” saved.')).toBeVisible();
  rows = await flat();
  expect(rows.find((r) => r.id === vehicle.id)).toMatchObject({ name: 'Vehicles', code: null });

  // Make the sub-account inactive; it leaves the Active view and shows under Inactive.
  await table.getByRole('button', { name: 'More actions for Fuel' }).click();
  await page.getByRole('menuitem', { name: 'Make inactive' }).click();
  await expect(page.getByText('Fuel is now inactive.')).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: /^Fuel/ })).toHaveCount(0);
  await page.getByLabel('Status', { exact: true }).selectOption('inactive');
  await expect(table.getByRole('row').filter({ hasText: /^Fuel/ })).toContainText('Inactive');
  expect((await flat(true)).find((r) => r.id === fuel.id)?.active).toBe(0);

  await table.getByRole('button', { name: 'More actions for Fuel' }).click();
  await page.getByRole('menuitem', { name: 'Make active' }).click();
  await expect(page.getByText('Fuel is now active.')).toBeVisible();
  expect((await flat()).find((r) => r.id === fuel.id)?.active).toBe(1);
});
