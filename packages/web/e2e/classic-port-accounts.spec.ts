import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/**
 * Behaviour ported from the classic `e2e/accounts.spec.ts` (design/m8-classic-e2e-port.md): the new-account form
 * refuses a blank name, and the chart's search finds a sub-account by number or name, lists a parent's
 * sub-accounts when searching the parent's name, and comes back in full when cleared. Invented names only.
 */
test('chart of accounts: blank name refused; search finds sub-accounts by number and name', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const tag = Math.random().toString(36).slice(2, 7);
  const add = async (name: string, code: string, parentId?: number) => {
    const res = await request.post('/api/accounts', {
      headers,
      data: { name, code, account_type: 'cash', ...(parentId ? { parent_account_id: parentId } : {}) },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    return (await res.json()).id as number;
  };
  const root = `Reserves ${tag}`;
  const parent = `Deposits ${tag}`;
  const child = `Payroll ${tag}`;
  const sibling = `Savings ${tag}`;
  const rootId = await add(root, `R${tag}`);
  const parentId = await add(parent, `P${tag}`, rootId);
  await add(child, `C${tag}`, parentId);
  await add(sibling, `S${tag}`, parentId);

  await page.goto('/chart-of-accounts');
  const table = page.getByRole('table', { name: 'Chart of accounts' });
  const names = async () =>
    (await table.locator('tbody tr td:nth-child(2) > span:first-child').allInnerTexts()).map((n) => n.trim());
  await expect(table.getByRole('cell', { name: child, exact: true })).toBeVisible();

  // Required name: the form says so and nothing is saved.
  await page.getByRole('button', { name: 'New account' }).click();
  const dialog = page.getByRole('dialog', { name: 'New account' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Enter an account name')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  const search = page.getByPlaceholder('Filter by name or number');

  // By the grandchild's number: only that sub-account.
  await search.fill(`C${tag}`);
  await expect.poll(names).toEqual([child]);

  // By its name: the same single row.
  await search.fill(child);
  await expect.poll(names).toEqual([child]);

  // By the parent's name: the parent, then its two sub-accounts under it.
  await search.fill(parent);
  await expect.poll(names).toEqual([parent, child, sibling]);

  // Clearing the search brings back the whole chart, the hierarchy in order.
  await search.fill('');
  await expect(table.getByRole('cell', { name: 'Accounts Payable (A/P)', exact: true })).toBeVisible();
  const all = await names();
  const at = all.indexOf(root);
  expect(at).toBeGreaterThanOrEqual(0);
  expect(all.slice(at, at + 4)).toEqual([root, parent, child, sibling]);
});
