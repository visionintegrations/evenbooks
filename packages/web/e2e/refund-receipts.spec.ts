import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/**
 * P4c refund receipts against the engine (design/p4-credits-paid-at-sale.md, PR3): a refund receipt from a bank
 * account shows as ONE "Refund Receipt" row in All sales and on the customer page (its credit memo is not listed
 * apart), leaves the customer's balance unchanged, stores the payment method and check no., and voids both halves.
 * Invented names only.
 */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label, exact: true });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('refund receipt from checking: one row, balance unchanged, payment details, void both halves', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const ok = async (res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) => {
    expect(res.ok(), `${what}: ${await res.text()}`).toBe(true);
    const body = await res.json();
    return body.data ?? body;
  };
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
  }[];
  const incomeId = flat.find((a) => a.slug === 'sales-of-service-income')!.id;
  const checking = await ok(
    await request.post('/api/accounts', {
      headers,
      data: { name: 'Tidewater Checking', account_type: 'bank', code: '1911' },
    }),
    'bank',
  );
  await ok(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Mooring fee',
        type: 'service',
        sellable: true,
        sell_price: 75,
        sell_account_id: incomeId,
      },
    }),
    'item',
  );
  const customer = await ok(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Quayside Rowing', currency_code: 'USD' },
    }),
    'customer',
  );
  const today = todayIso();
  const balance = async () => {
    const rep = await ok(
      await request.get(
        `/api/reports/customer-balance-summary?asDate=${today}&customersIds[]=${customer.id}`,
        { headers },
      ),
      'balance',
    );
    const rows = (rep.customers ?? rep.data?.customers ?? []) as { id: number; total: { amount: number } }[];
    return rows.find((r) => r.id === customer.id)?.total.amount ?? 0;
  };
  const before = await balance();

  // Enter the refund receipt.
  await page.goto('/refund-receipts/new');
  // Wait for the account options to load (the checking account is listed) before asserting an absence.
  await expect(page.getByLabel('Refund from').locator(`option[value="${checking.id}"]`)).toHaveCount(1);
  await expect(
    page.getByLabel('Refund from').locator('option', { hasText: 'Undeposited Funds' }),
  ).toHaveCount(0);
  await pick(page, 'Customer', 'Quayside Rowing');
  await pick(page, 'Product or service, line 1', 'Mooring fee');
  await page.getByLabel('Refund from').selectOption(String(checking.id));
  await page.getByLabel('Payment method').selectOption('check');
  await page.getByLabel('Check no.').fill('2045');
  await expect(page.getByLabel('Totals')).toContainText('$75.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/Refund receipt .* saved\./)).toBeVisible();

  const list = (await ok(await request.get('/api/ob/refund-receipts', { headers }), 'list')) as {
    id: number;
    amount: number;
  }[];
  const rr = list[0]!;
  expect(Number(rr.amount)).toBe(75);
  // Payment details stored with it (D7).
  const details = await ok(
    await request.get(`/api/ob/payment-details/refund_receipt/${rr.id}`, { headers }),
    'payment details',
  );
  expect(details).toMatchObject({ payment_method: 'check', check_number: '2045' });
  // The customer's balance is unchanged (A/R nets to zero).
  expect(await balance()).toBe(before);

  // One row in All sales, none for its credit memo. The "none" checks wait for the credit memo rows to load
  // (credit notes and their voids), so they can't pass on a list that hasn't loaded them yet.
  const memosLoaded = () =>
    Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/api/credit-notes') && r.ok()),
      page.waitForResponse(
        (r) => r.url().includes('/api/voids') && r.url().includes('document_type=CreditNote') && r.ok(),
      ),
    ]);
  let loaded = memosLoaded();
  await page.goto('/sales/all');
  await loaded;
  await expect(page.getByRole('row', { name: /Refund Receipt.*Quayside Rowing/ })).toHaveCount(1);
  await expect(page.getByRole('row', { name: /Credit Memo.*Quayside Rowing/ })).toHaveCount(0);
  // The same on the customer's transaction list.
  loaded = memosLoaded();
  await page.goto(`/customers/${customer.id}`);
  await loaded;
  const txns = page.getByRole('table', { name: 'Transactions' });
  await expect(txns.getByRole('row', { name: /Refund Receipt/ })).toHaveCount(1);
  await expect(txns.getByRole('row', { name: /Credit Memo/ })).toHaveCount(0);

  // Open it: amounts read-only, the check no. shown; a text change saves.
  await txns.getByRole('row', { name: /Refund Receipt/ }).click();
  await expect(page).toHaveURL(new RegExp(`/refund-receipts/${rr.id}$`));
  await expect(
    page.getByText('To change amounts, void this refund receipt and enter a new one.'),
  ).toBeVisible();
  await expect(page.getByLabel('Check no.')).toHaveValue('2045');
  await page.getByLabel('Note for statements').fill('Season cancelled');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Refund receipt updated.')).toBeVisible();

  // Void: both halves reversed in one go.
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void refund receipt' }).click();
  // The header's Voided badge (scoped: a toast or list text can't make a second match).
  await expect(
    page.getByRole('heading', { level: 1 }).locator('..').getByText('Voided', { exact: true }),
  ).toBeVisible();
  const after = await ok(await request.get(`/api/ob/refund-receipts/${rr.id}`, { headers }), 'after void');
  expect(after.voided).toBe(true);
  for (const [type, id] of [
    ['CreditNote', after.credit_note_id],
    ['RefundCreditNote', after.refund_credit_note_id],
  ]) {
    const voids = await ok(
      await request.get(`/api/voids?document_type=${type}&ids=${id}`, { headers }),
      type,
    );
    expect((voids as { document_id: number }[]).map((v) => v.document_id)).toContain(id);
  }
  expect(await balance()).toBe(before);
  await page.goto('/sales/all');
  await expect(page.getByRole('row', { name: /Refund Receipt.*Quayside Rowing/ })).toContainText('Voided');
});
