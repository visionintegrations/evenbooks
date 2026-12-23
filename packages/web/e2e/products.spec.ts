import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
interface RawItem {
  id: number;
  name: string;
  type: string;
  code: string | null;
  active: number | boolean;
  sellable: number | boolean;
  purchasable: number | boolean;
  sell_price: number | null;
  cost_price: number | null;
  sell_account_id: number | null;
  cost_account_id: number | null;
  inventory_account_id: number | null;
  sell_tax_rate_id: number | null;
  reorder_point: number | null;
  sell_description: string | null;
}

test('products and services: create service and inventory, edit, make inactive', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  // The engine creates tax rates inactive; activate it so the item form offers it.
  const rate: { id: number } = await (
    await request.post('/api/tax-rates', { headers, data: { name: 'State tax', code: 'ST', rate: 6.25 } })
  ).json();
  await request.put(`/api/tax-rates/${rate.id}/activate`, { headers });
  const accounts: { id: number; slug: string }[] = (
    await (await request.get('/api/accounts?structure=flat', { headers })).json()
  ).accounts;
  const slug = (s: string) => accounts.find((a) => a.slug === s)!.id;
  const items = async (inactive = false): Promise<RawItem[]> =>
    (
      await (
        await request.get(`/api/items?page=1&page_size=50${inactive ? '&inactive_mode=true' : ''}`, {
          headers,
        })
      ).json()
    ).data;

  // "+ New → Add product/service" lands on the type chooser.
  await page.goto('/new/product');
  await expect(page).toHaveURL(/\/products\?new=/);
  await expect(page.getByText('Bundle')).toBeVisible();
  await page
    .getByRole('listitem')
    .filter({ hasText: /^Service/ })
    .click();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText('Enter a name')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Garden design hour');
  await page.getByLabel('SKU', { exact: true }).fill('GD-1');
  await page.getByLabel('Sales description', { exact: true }).fill('Garden design, per hour');
  await page.getByLabel('Sales price/rate').fill('85.50');
  await page.getByLabel('Sales tax').selectOption({ label: 'State tax (6.25%)' });
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Product\/service “Garden design hour” saved\.$/)).toBeVisible();
  await expect(page).toHaveURL(/\/products$/);
  const row = page.locator('tbody').getByRole('row').filter({ hasText: 'Garden design hour' });
  await expect(row).toContainText('GD-1');
  await expect(row).toContainText('Service');
  await expect(row).toContainText('85.50');
  await expect(row).toContainText('Yes');

  // Inventory: both sides forced on, COGS and inventory asset defaulted.
  await page.getByRole('button', { name: 'New product or service' }).click();
  await page
    .getByRole('listitem')
    .filter({ hasText: /^Inventory/ })
    .click();
  await expect(page.getByLabel('Sold to customers')).toBeDisabled();
  await expect(page.getByLabel('Initial quantity on hand')).toBeDisabled();
  await page.getByLabel('Name', { exact: true }).fill('Cedar planter box');
  await page.getByLabel('SKU', { exact: true }).fill('CPB-2');
  await page.getByLabel('Reorder point', { exact: true }).fill('5');
  await page.getByLabel('Sales price/rate').fill('49');
  await page.getByLabel('Cost', { exact: true }).fill('21.25');
  await expect(page.locator('#item-expense option:checked')).toHaveText('Cost of Goods Sold');
  await expect(page.locator('#item-inv-account option:checked')).toHaveText('Inventory Asset');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Product\/service “Cedar planter box” saved\.$/)).toBeVisible();
  await expect(page.locator('tbody').getByRole('row').filter({ hasText: 'Cedar planter box' })).toContainText(
    'Inventory',
  );

  let saved = await items();
  const svc = saved.find((i) => i.name === 'Garden design hour')!;
  expect(svc).toMatchObject({
    type: 'service',
    code: 'GD-1',
    sell_price: 85.5,
    sell_account_id: slug('sales-of-service-income'),
    sell_tax_rate_id: rate.id,
    sell_description: 'Garden design, per hour',
  });
  expect(Boolean(svc.purchasable)).toBe(false);
  const inv = saved.find((i) => i.name === 'Cedar planter box')!;
  expect(inv).toMatchObject({
    type: 'inventory',
    sell_price: 49,
    cost_price: 21.25,
    cost_account_id: slug('cost-of-goods-sold'),
    inventory_account_id: slug('inventory-asset'),
    sell_account_id: slug('sales-of-product-income'),
    reorder_point: 5,
  });

  // Edit: change price, drop the tax.
  await page.getByRole('button', { name: 'Edit Garden design hour' }).click();
  await expect(page.getByLabel('Sales price/rate')).toHaveValue('85.50');
  await page.getByLabel('Sales price/rate').fill('90');
  await page.getByLabel('Sales tax').selectOption({ label: 'No sales tax' });
  await page.getByRole('button', { name: 'Save and close' }).click();
  // The create toast can still be on screen: wait for the dialog to close and the row to change.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    page.locator('tbody').getByRole('row').filter({ hasText: 'Garden design hour' }),
  ).toContainText('90.00');
  saved = await items();
  expect(saved.find((i) => i.id === svc.id)).toMatchObject({ sell_price: 90, sell_tax_rate_id: null });

  // Make inactive: gone from Active, shown under Inactive, and inactive in the engine.
  await page.getByRole('button', { name: 'More actions for Cedar planter box' }).click();
  await page.getByRole('menuitem', { name: 'Make inactive' }).click();
  await expect(page.getByText(/^Cedar planter box is now inactive\.$/)).toBeVisible();
  await expect(page.locator('tbody').getByRole('row').filter({ hasText: 'Cedar planter box' })).toHaveCount(
    0,
  );
  await page.getByLabel('Status', { exact: true }).selectOption('inactive');
  await expect(page.locator('tbody').getByRole('row').filter({ hasText: 'Cedar planter box' })).toContainText(
    'Inactive',
  );
  const inactive = await items(true);
  expect(inactive.map((i) => i.id)).toEqual([inv.id]);
  expect((await items()).map((i) => i.id)).toEqual([svc.id]);
});
