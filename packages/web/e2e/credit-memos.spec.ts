import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/**
 * P4d credit memos against the engine (design/p4-credits-paid-at-sale.md, PR4): a credit memo shows under Credits
 * in Receive payment; ticking the invoice and the credit leaves the rest to pay, and a double-clicked Save applies
 * the credit once. A second credit memo is refunded from a bank account; its void is refused while the refund
 * stands, the refund is voided from the Applied-to list, then the memo voids. The first memo's void is refused while
 * it is applied, Remove unapplies it, then it voids. Invented names only.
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

test('credit memo: used in receive payment once, refunded, unapplied and voided', async ({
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
      data: { name: 'Lighthouse Checking', account_type: 'bank', code: '1912' },
    }),
    'bank',
  );
  const item = await ok(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Sail repair',
        type: 'service',
        sellable: true,
        sell_price: 30,
        sell_account_id: incomeId,
      },
    }),
    'item',
  );
  const customer = await ok(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Breakwater Sailing', currency_code: 'USD' },
    }),
    'customer',
  );
  const today = todayIso();
  const invoice = await ok(
    await request.post('/api/sale-invoices', {
      headers,
      data: {
        customer_id: customer.id,
        invoice_date: today,
        due_date: today,
        delivered: true,
        entries: [{ index: 1, item_id: item.id, rate: 100, quantity: 1 }],
      },
    }),
    'invoice',
  );
  const invoiceId = invoice.id;
  const invoiceNo = (await ok(await request.get(`/api/sale-invoices/${invoiceId}`, { headers }), 'inv'))
    .invoice_no as string;

  const enterCreditMemo = async () => {
    await page.goto('/credit-memos/new');
    await pick(page, 'Customer', 'Breakwater Sailing');
    await pick(page, 'Product or service, line 1', 'Sail repair');
    await expect(page.getByLabel('Totals')).toContainText('$30.00');
    await page.getByRole('button', { name: 'Save and close' }).click();
    await expect(page.getByText(/Credit memo .* saved\./)).toBeVisible();
    const list = await ok(
      await request.get('/api/credit-notes?column_sort_by=credit_date&sort_order=desc', { headers }),
      'credit notes',
    );
    const rows = (list.credit_notes ?? list) as { id: number; credits_remaining: number }[];
    return rows.map((r) => r.id).sort((a, b) => b - a)[0]!;
  };

  // 1. Credit memo of 30.00, listed in All sales as an unapplied credit.
  const memo1 = await enterCreditMemo();
  await page.goto('/sales/all');
  await expect(page.getByRole('row', { name: /Credit Memo.*Breakwater Sailing/ })).toContainText('Unapplied');

  // 2. Receive payment: tick the invoice, then the credit memo → 70.00 left to pay. A double click saves once.
  await page.goto(`/receive-payment?customerId=${customer.id}`);
  await page.getByRole('checkbox', { name: `Apply to invoice ${invoiceNo}` }).check();
  const credits = page.getByRole('table', { name: 'Credits' });
  await credits.getByRole('checkbox', { name: /^Use Credit memo/ }).check();
  await expect(credits.getByRole('textbox', { name: /^Amount used from Credit memo/ })).toHaveValue('30.00');
  await expect(page.getByLabel('Amount received')).toHaveValue('70.00');
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/ob/receive-payment') posts.push(r.url());
  });
  const saved = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/ob/receive-payment' && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Save and close' }).dblclick();
  expect((await saved).status()).toBe(201);
  // The form closes after the save; one POST only (one key per Save click, and the click is single-flight).
  await expect(page.getByRole('form', { name: 'Receive payment' })).toHaveCount(0);
  expect(posts).toHaveLength(1);

  const inv = await ok(await request.get(`/api/sale-invoices/${invoiceId}`, { headers }), 'invoice after');
  expect(Number(inv.due_amount)).toBe(0);
  const cn1 = await ok(await request.get(`/api/credit-notes/${memo1}`, { headers }), 'memo 1');
  expect(Number(cn1.credits_remaining)).toBe(0);
  const applied = (await ok(
    await request.get(`/api/credit-notes/${memo1}/applied-invoices`, { headers }),
    'applied',
  )) as { amount: number }[];
  expect(applied).toHaveLength(1);
  expect(Number(applied[0]!.amount)).toBe(30);
  const payments = await ok(await request.get('/api/payments-received', { headers }), 'payments');
  expect((payments.data ?? payments.payment_receives ?? payments) as unknown[]).toHaveLength(1);

  // 3. A second credit memo, refunded from checking.
  const memo2 = await enterCreditMemo();
  await page.goto(`/credit-memos/${memo2}`);
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Give a refund' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Refund from').selectOption(String(checking.id));
  await expect(dialog.getByLabel('Amount')).toHaveValue('30.00');
  await dialog.getByRole('button', { name: 'Record refund' }).click();
  await expect(page.getByText('Refund of $30.00 recorded.')).toBeVisible();
  const applies = page.getByRole('table', { name: 'Credit applied to' });
  await expect(applies.getByRole('row', { name: /Refund/ })).toContainText('Lighthouse Checking');

  // Void refused while refunded; void the refund from the list, then the memo.
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void credit memo' }).click();
  await expect(page.getByText(/Remove those first/)).toBeVisible();
  await page.getByRole('button', { name: 'Show where it’s applied' }).click();
  await applies.getByRole('button', { name: /^Void refund of/ }).click();
  await page.getByRole('button', { name: 'Void refund' }).click();
  await expect(page.getByText('The refund is voided.')).toBeVisible();
  await expect(applies.getByRole('row', { name: /Refund/ })).toContainText('Voided');
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void credit memo' }).click();
  await expect(
    page.getByRole('heading', { level: 1 }).locator('..').getByText('Voided', { exact: true }),
  ).toBeVisible();

  // 4. The first memo: void refused while applied; Remove unapplies it (invoice open again), then it voids.
  await page.goto(`/credit-memos/${memo1}`);
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void credit memo' }).click();
  await expect(page.getByText(/Remove those first/)).toBeVisible();
  await page.getByRole('button', { name: 'Show where it’s applied' }).click();
  await page.getByRole('button', { name: `Remove credit from invoice ${invoiceNo}` }).click();
  await expect(page.getByText(`Credit removed from invoice ${invoiceNo}.`)).toBeVisible();
  const reopened = await ok(await request.get(`/api/sale-invoices/${invoiceId}`, { headers }), 'reopened');
  expect(Number(reopened.due_amount)).toBe(30);
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void credit memo' }).click();
  await expect(
    page.getByRole('heading', { level: 1 }).locator('..').getByText('Voided', { exact: true }),
  ).toBeVisible();
  const voids = (await ok(
    await request.get(`/api/voids?document_type=CreditNote&ids=${memo1},${memo2}`, { headers }),
    'voids',
  )) as { document_id: number }[];
  expect(voids.map((v) => v.document_id).sort()).toEqual([memo1, memo2].sort());
});
