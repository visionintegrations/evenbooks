import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { newCompany } from './session';

/** G39: default accounts for new items. Invented names only. */
const section = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const ok = async (res: APIResponse, what: string) => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return res.json();
};

test('item default accounts: set in Settings, prefilled on a new item', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const account = async (name: string, account_type: string, code: string): Promise<{ id: number }> => {
    const r: { id?: number; data?: { id?: number } } = await ok(
      await request.post('/api/accounts', { headers, data: { name, account_type, code } }),
      name,
    );
    return { id: Number(r.id ?? r.data?.id) };
  };
  const income = await account('Workshop sales', 'income', '4901');
  const cost = await account('Workshop materials used', 'cost-of-goods-sold', '5902');
  const stock = await account('Workshop stock', 'inventory', '1291');

  await page.goto('/settings?tab=sales');
  const products = section(page, 'Products and services');
  await page.getByRole('button', { name: 'Edit Products and services' }).click();
  await page.getByLabel('Default income account for products').selectOption({ label: 'Workshop sales' });
  await page
    .getByLabel('Default cost account for inventory items')
    .selectOption({ label: 'Workshop materials used' });
  await page.getByLabel('Default inventory asset account').selectOption({ label: 'Workshop stock' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Settings saved\.$/).last()).toBeVisible();
  await expect(products).toContainText('Workshop sales');
  await expect(products).toContainText('Workshop materials used');
  await expect(products).toContainText('Workshop stock');

  // The engine stores them in its items group.
  const settings: { group: string; key: string; value: unknown }[] = await (
    await request.get('/api/settings', { headers })
  ).json();
  const setting = (key: string) => Number(settings.find((s) => s.group === 'items' && s.key === key)?.value);
  expect(setting('preferred_sell_account')).toBe(income.id);
  expect(setting('preferred_cost_account')).toBe(cost.id);
  expect(setting('preferred_inventory_account')).toBe(stock.id);

  // A new inventory item starts with all three.
  await page.goto('/products');
  await page.getByRole('button', { name: 'New product or service' }).click();
  await page
    .getByRole('listitem')
    .filter({ hasText: /^Inventory/ })
    .click();
  await expect(page.locator('#item-income option:checked')).toHaveText('Workshop sales');
  await expect(page.locator('#item-expense option:checked')).toHaveText('Workshop materials used');
  await expect(page.locator('#item-inv-account option:checked')).toHaveText('Workshop stock');
  await page.getByLabel('Name', { exact: true }).fill('Oak stool kit');
  await page.getByLabel('Sales price/rate').fill('60');
  await page.getByLabel('Cost', { exact: true }).fill('25');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Product\/service “Oak stool kit” saved\.$/)).toBeVisible();
  const saved: {
    name: string;
    sell_account_id: number;
    cost_account_id: number;
    inventory_account_id: number;
  }[] = (await (await request.get('/api/items?page=1&page_size=50', { headers })).json()).data;
  expect(saved.find((i) => i.name === 'Oak stool kit')).toMatchObject({
    sell_account_id: income.id,
    cost_account_id: cost.id,
    inventory_account_id: stock.id,
  });

  // A service keeps the service income account.
  await page.getByRole('button', { name: 'New product or service' }).click();
  await page
    .getByRole('listitem')
    .filter({ hasText: /^Service/ })
    .click();
  await expect(page.locator('#item-income option:checked')).toHaveText('Sales of Service Income');
});
