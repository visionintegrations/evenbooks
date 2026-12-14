import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * B2/B3 screens against a live engine: estimate → acceptance link answered signed out → progress invoices →
 * Converted; delayed charge + credit added to an invoice (closed, then reopened when the invoice is voided);
 * a customer statement that ties to the customer balance. Invented names only.
 */
test.setTimeout(300_000);

const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

type Headers = Record<string, string>;
const json = async (res: Awaited<ReturnType<APIRequestContext['get']>>, what: string) => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return res.json();
};

async function seed(request: APIRequestContext, headers: Headers) {
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Sail repair',
        type: 'service',
        code: 'SAIL-R',
        sellable: true,
        sell_price: 1000,
        sell_account_id: income.id,
      },
    }),
    'item',
  );
  const customer = await json(
    await request.post('/api/customers', {
      headers,
      data: {
        customer_type: 'business',
        display_name: 'Harbor Sail Loft',
        company_name: 'Harbor Sail Loft',
        currency_code: 'USD',
      },
    }),
    'customer',
  );
  return String(customer.id ?? customer.data?.id);
}

const summary = async (request: APIRequestContext, headers: Headers, id: string) => {
  const body = await json(await request.get(`/api/ob/estimates/${id}/summary`, { headers }), 'summary');
  return body.data ?? body;
};

test('estimates, delayed charges and statements against the engine', async ({ page, request, browser }) => {
  const { headers } = await newCompany(request, page);
  const customerId = await seed(request, headers);

  // Estimate form: customer, one line of 1,000.00, Save and close.
  await page.goto('/estimates/new');
  await pick(page, 'Customer', 'Harbor Sail Loft');
  await pick(page, 'Product or service, line 1', 'Sail repair');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Estimate \S+ saved \(\$1,000\.00\)\.$/)).toBeVisible();
  await expect(page).toHaveURL(/\/estimates$/);
  const estimates = await json(await request.get('/api/sale-estimates?page_size=10', { headers }), 'list');
  const est = (estimates.sales_estimates ?? estimates.data)[0];
  const estimateId = String(est.id);
  const row = page.getByRole('row').filter({ hasText: 'Harbor Sail Loft' });
  await expect(row).toContainText('Pending');

  // Share acceptance link, then answer it signed out.
  await page.getByRole('button', { name: /^More actions for estimate/ }).click();
  await page.getByRole('menuitem', { name: 'Share acceptance link' }).click();
  await page.getByRole('button', { name: 'Create link' }).click();
  await expect(page.getByText(/^New link created\.$/)).toBeVisible();
  const url = await page.locator('#accept-link').inputValue();
  const token = url.split('/').pop()!;
  await page.keyboard.press('Escape');

  const guest = await browser.newContext({ baseURL: process.env.WEB_BASE_URL ?? 'http://localhost:5180' });
  const pub = await guest.newPage();
  await pub.goto(`/estimate/${token}`);
  await expect(pub.getByRole('heading', { name: /^Estimate / })).toBeVisible();
  await pub.getByRole('button', { name: 'Accept estimate' }).click();
  await expect(pub.getByText('Type your name to respond.')).toBeVisible();
  await pub.getByLabel('Your name').fill('Robin Quay');
  await pub.getByRole('button', { name: 'Accept estimate' }).click();
  await expect(pub.getByText(/Accepted by Robin Quay\./)).toBeVisible();
  await pub.goto('/estimate/not-a-real-token');
  await expect(pub.getByText('This link is not valid')).toBeVisible();
  await guest.close();
  expect((await summary(request, headers, estimateId)).accepted_by).toBe('Robin Quay');

  // Progress invoice 1: 40% of each line.
  await page.reload();
  await expect(row).toContainText('Accepted');
  await row.getByRole('button', { name: 'Create invoice' }).click();
  await page.getByLabel('Same percentage on every line').check();
  await page.getByLabel('Percentage', { exact: true }).fill('40');
  await expect(page.getByRole('dialog')).toContainText('$400.00');
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click();
  await expect(page.getByText(/^Invoice created for \$400\.00\.$/)).toBeVisible();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  await expect(page.getByText(/Created from/)).toBeVisible();

  // The engine refuses more than what is left on a line (the dialog caps it, so ask the API directly).
  const over = await request.post(`/api/ob/estimates/${estimateId}/progress-invoices`, {
    headers,
    data: {
      mode: 'lines',
      lines: [{ estimateEntryIndex: 1, amount: 700 }],
      invoiceDate: '2026-12-13',
      dueDate: '2027-01-12',
    },
  });
  expect(over.status()).toBeGreaterThanOrEqual(400);
  expect(over.status()).toBeLessThan(500);

  // Progress invoice 2: custom amount warns above the remainder; the remaining total converts the estimate.
  await page.goto('/estimates');
  await row.getByRole('button', { name: 'Create invoice' }).click();
  await page.getByLabel('Enter an amount per line').check();
  await page.getByLabel('Amount to invoice, line 1').fill('700');
  await expect(page.getByText('Capped at 600.00')).toBeVisible();
  await page.getByLabel('Remaining total').check();
  await expect(page.getByRole('dialog')).toContainText('$600.00');
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click();
  await expect(page.getByText(/^Invoice created for \$600\.00\.$/)).toBeVisible();
  const done = await summary(request, headers, estimateId);
  expect(done.status).toBe('converted');
  expect(done.remaining_amount).toBe(0);
  await page.goto('/estimates');
  await expect(row).toContainText('Converted');

  // Delayed charge 250.00 and delayed credit 50.00 for the customer.
  for (const [path, rate] of [
    ['/delayed-charges/new', '250'],
    ['/delayed-credits/new', '50'],
  ] as const) {
    await page.goto(`${path}?customerId=${customerId}`);
    if (!(await page.getByRole('combobox', { name: 'Customer' }).inputValue()))
      await pick(page, 'Customer', 'Harbor Sail Loft');
    await pick(page, 'Product or service, line 1', 'Sail repair');
    await page.getByLabel('Qty, line 1').fill('1');
    await page.getByLabel('Rate, line 1').fill(rate);
    await page.getByRole('button', { name: 'More save options' }).click();
    await page.getByRole('menuitem', { name: 'Save and close' }).click();
    await expect(
      page.getByText(new RegExp(`^Delayed (charge|credit) saved \\(\\$${rate}\\.00\\)\\.$`)),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/customers/${customerId}$`));
  }

  // Invoice: Add to invoice picks both; the engine adds them as lines and closes them.
  await page.goto(`/invoices/new?customerId=${customerId}`);
  await pick(page, 'Product or service, line 1', 'Sail repair');
  await page.getByRole('button', { name: 'Add to invoice' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add to invoice' });
  // Each Add turns into Remove, so click the first remaining Add until none are left.
  const addButtons = drawer.getByRole('button', { name: 'Add', exact: true });
  await expect(addButtons).toHaveCount(2);
  await addButtons.first().click();
  await expect(addButtons).toHaveCount(1);
  await addButtons.first().click();
  await expect(drawer.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('table', { name: 'Added delayed charges and credits' }).getByRole('row'),
  ).toHaveCount(2);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceId = page.url().split('/').pop()!;
  const listDelayed = async () =>
    (
      await json(
        await request.get(`/api/ob/delayed-transactions?customerId=${customerId}`, { headers }),
        'delayed',
      )
    ).data as { status: string }[];
  expect((await listDelayed()).map((d) => d.status)).toEqual(['closed', 'closed']);
  const inv = await json(await request.get(`/api/sale-invoices/${invoiceId}`, { headers }), 'invoice');
  expect((inv.data ?? inv).total).toBe(1200);

  // Voiding the invoice reopens them (A1: posted invoices are voided, never deleted).
  await json(
    await request.post(`/api/sale-invoices/${invoiceId}/void`, { headers, data: { reason: 'e2e reopen' } }),
    'void invoice',
  );
  expect((await listDelayed()).map((d) => d.status)).toEqual(['open', 'open']);

  // Statement from the customer: its balance ties to the customer's balance.
  const cust = await json(await request.get(`/api/customers/${customerId}`, { headers }), 'customer');
  const balance = (cust.data ?? cust).closing_balance as number;
  expect(balance).toBe(1000);
  await page.goto(`/statements/new?customerId=${customerId}`);
  const stRow = page.getByRole('row').filter({ hasText: 'Harbor Sail Loft' });
  await expect(stRow).toContainText('$1,000.00');
  await expect(stRow.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^1 statement saved\.$/)).toBeVisible();
});
