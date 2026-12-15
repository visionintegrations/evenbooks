import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/** M8 P8 (G19) inventory qty adjustment against the engine. Invented names only. */
type Headers = Record<string, string>;

const json = async (res: Awaited<ReturnType<APIRequestContext['get']>>, what: string) => {
  expect(res.ok(), `${what}: ${res.status()} ${await res.text()}`).toBe(true);
  const body = await res.json();
  return body.data ?? body;
};

const qtyOnHand = async (request: APIRequestContext, headers: Headers, id: number) =>
  Number((await json(await request.get(`/api/items/${id}`, { headers }), 'item')).quantity_on_hand ?? 0);

const pickProduct = async (page: Page, line: number, name: string) => {
  const box = page.getByRole('combobox', { name: `Product, line ${line}`, exact: true });
  await box.click();
  await box.fill(name);
  await page
    .getByRole('option', { name: new RegExp(`^${name}`) })
    .first()
    .click();
};

test('adjust quantity: increase from the product row, decrease from + New, below zero blocked, void', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
  }[];
  const slug = (s: string) => flat.find((a) => a.slug === s)!.id;
  await json(
    await request.post('/api/accounts', {
      headers,
      data: { name: 'Inventory Shrinkage', account_type: 'cost-of-goods-sold', code: '5901' },
    }),
    'shrinkage account',
  );
  const item = await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Shelf bracket',
        type: 'inventory',
        sellable: true,
        purchasable: true,
        sell_price: 9,
        cost_price: 5,
        sell_account_id: slug('sales-of-product-income'),
        cost_account_id: slug('cost-of-goods-sold'),
        inventory_account_id: slug('inventory-asset'),
      },
    }),
    'item',
  );
  const itemId = Number(item.id);

  // 1. Products row → Adjust quantity: +10 at the prefilled purchase cost.
  await page.goto('/products');
  await page.getByRole('button', { name: 'More actions for Shelf bracket' }).click();
  await page.getByRole('menuitem', { name: 'Adjust quantity' }).click();
  await expect(page).toHaveURL(/\/inventory-adjustments\/new\?itemId=/);
  await expect(page.getByLabel('Inventory adjustment account')).toHaveValue('Inventory Shrinkage');
  await expect(page.getByTestId('on-hand-1')).toHaveText('0');
  await page.getByLabel('Change in qty, line 1').fill('10');
  await expect(page.getByLabel('New qty, line 1')).toHaveValue('10');
  await expect(page.getByLabel('Unit cost, line 1')).toHaveValue('5.00');
  await page.getByLabel('Reference no.').fill('COUNT-1');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/inventory-adjustments\/\d+$/);
  await expect(page.getByTestId('doc-change')).toHaveText('+10');
  await expect(page.getByTestId('doc-amount')).toHaveText('$50.00');
  await expect.poll(() => qtyOnHand(request, headers, itemId)).toBe(10);

  // 2. + New → Inventory qty adjustment: new qty 7 means a change of -3.
  await page.goto('/dashboard');
  await page.getByTitle('Create (Ctrl+Alt+N)').click();
  await page.getByPlaceholder('Create new').fill('Inventory');
  await page.getByRole('link', { name: /Inventory qty adjustment/ }).click();
  await expect(page).toHaveURL(/\/inventory-adjustments\/new$/);
  await pickProduct(page, 1, 'Shelf bracket');
  await expect(page.getByTestId('on-hand-1')).toHaveText('10');
  await page.getByLabel('New qty, line 1').fill('7');
  await expect(page.getByLabel('Change in qty, line 1')).toHaveValue('-3');
  await expect(page.getByLabel('Unit cost, line 1')).toHaveCount(0);
  await page.getByLabel('Memo').fill('Three damaged in storage');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/inventory-adjustments\/\d+$/);
  const decreaseUrl = page.url();
  await expect(page.getByTestId('doc-change')).toHaveText('-3');
  await expect.poll(() => qtyOnHand(request, headers, itemId)).toBe(7);

  // 3. Below zero is blocked on the line before anything is posted; the engine refuses it too.
  await page.goto('/inventory-adjustments/new');
  await pickProduct(page, 1, 'Shelf bracket');
  let posted = false;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/ob/inventory-adjustments')) posted = true;
  });
  await page.getByLabel('Change in qty, line 1').fill('-50');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByTestId('line-error-1')).toContainText('below zero');
  expect(posted).toBe(false);
  const refused = await request.post('/api/ob/inventory-adjustments', {
    headers,
    data: {
      date: new Date().toISOString().slice(0, 10),
      adjustment_account_id: slug('cost-of-goods-sold'),
      lines: [{ item_id: itemId, quantity_change: -50 }],
    },
  });
  expect(refused.status()).toBe(422);
  expect(await refused.text()).toContain('INVENTORY_QTY_BELOW_ZERO');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Cancel' }).click();

  // 4. The list shows both; voiding the decrease puts the 3 back.
  await page.goto('/inventory-adjustments');
  const table = page.getByRole('table', { name: 'Inventory qty adjustments' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table).toContainText('COUNT-1');
  await page.goto(decreaseUrl);
  await page.getByRole('button', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void adjustment' }).click();
  await expect(page.getByText('Voided', { exact: true }).first()).toBeVisible();
  await expect.poll(() => qtyOnHand(request, headers, itemId)).toBe(10);
  await page.goto('/inventory-adjustments');
  await expect(table.getByText('Voided')).toBeVisible();
});
