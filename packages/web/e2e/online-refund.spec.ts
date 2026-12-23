import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M7d Refund action for online payments against a live engine with the test payment provider on
 * (OB_PAYMENTS_TEST_PROVIDER=true): an invoice of 200 paid online shows Refund on Sales transactions; a refund of 50
 * reopens the invoice by 50 and leaves 150 refundable; refunding the rest (the default amount) reopens it in full and
 * the action goes away; the payment's processing fee is then voided from the row's Processing fee action (M7e). A
 * stubbed "provider not set up" answer shows the disabled action. Skipped when the server has
 * the test provider off (CI: see docs/evenbooks/KNOWN_ISSUES.md). Invented names only.
 */
test.setTimeout(600_000);

type Headers = Record<string, string>;
type Res = Awaited<ReturnType<APIRequestContext['get']>>;
const json = async (res: Res, what: string) => {
  const text = await res.text();
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${text}`);
  return text.trim() ? JSON.parse(text) : {};
};
const idOf = (body: { id?: unknown; data?: { id?: unknown } }) => String(body.id ?? body.data?.id);
/** The company's today (newCompany builds companies in America/New_York). */
const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

/** Turns on the test provider for this company; skips the test when the server has it off (fails in strict mode). */
async function enableTestProvider(request: APIRequestContext, headers: Headers) {
  const settings = await json(
    await request.get('/api/ob/payments/settings', { headers }),
    'payment settings',
  );
  const provider = (settings.providers ?? []).find((p: { id: string }) => p.id === 'test');
  // M7e strict mode (CI): a missing test provider fails the test instead of skipping it.
  if (!provider?.enabled && process.env.E2E_REQUIRE_TEST_PROVIDER === '1')
    throw new Error(
      'The test payment provider is off on this server, but E2E_REQUIRE_TEST_PROVIDER=1 requires it.',
    );
  test.skip(
    !provider?.enabled,
    'The test payment provider is off on this server (OB_PAYMENTS_TEST_PROVIDER).',
  );
  await json(
    await request.put('/api/ob/payments/settings', {
      headers,
      data: { provider: 'test', default_card: true, default_bank: true, allow_partial: true },
    }),
    'save payment settings',
  );
}

/**
 * An invoice of 200 for a new customer, paid in full through the test checkout with a 3.20 processing fee. The
 * payment goes to a clearing account (not Undeposited Funds), so the fee is posted as its own document (M7e).
 */
async function paidOnline(request: APIRequestContext, headers: Headers) {
  const clearing = await json(
    await request.post('/api/accounts', {
      headers,
      data: { name: 'Card payments clearing', account_type: 'other-current-asset' },
    }),
    'clearing account',
  );
  await json(
    await request.put('/api/ob/payments/settings', {
      headers,
      data: { deposit_account_id: Number(idOf(clearing)) },
    }),
    'payment deposit account',
  );
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  const item = await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Sail repair',
        type: 'service',
        sellable: true,
        sell_price: 200,
        sell_account_id: income.id,
      },
    }),
    'item',
  );
  const customer = await json(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Harbor Rigging Co', currency_code: 'USD' },
    }),
    'customer',
  );
  const invoice = await json(
    await request.post('/api/sale-invoices', {
      headers,
      data: {
        customer_id: idOf(customer),
        invoice_date: today(),
        due_date: today(),
        delivered: true,
        entries: [{ index: 1, item_id: idOf(item), rate: 200, quantity: 1 }],
      },
    }),
    'invoice',
  );
  const invoiceId = idOf(invoice);
  const link = await json(
    await request.post(`/api/ob/invoices/${invoiceId}/share-link`, { headers, data: {} }),
    'share link',
  );
  const pay = await json(
    await request.post(`/api/ob/public/invoices/${link.token}/pay`, {
      data: { amount: '200.00', method: 'card' },
    }),
    'pay',
  );
  const ref = String(pay.redirect_url).split('/pay/test/')[1];
  const approved = await json(
    await request.post(`/api/ob/payments/test-checkout/${ref}/approve`, { data: { fee: '3.20' } }),
    'approve',
  );
  expect(approved.result).toBe('posted');
  return { invoiceId, customerId: idOf(customer) };
}

async function invoiceDue(request: APIRequestContext, headers: Headers, invoiceId: string) {
  const inv = await json(await request.get(`/api/sale-invoices/${invoiceId}`, { headers }), 'invoice');
  const data = inv.data ?? inv.sale_invoice ?? inv;
  return Number(data.due_amount ?? 0);
}

const paymentRow = (page: Page) =>
  page
    .locator('tbody')
    .getByRole('row')
    .filter({ hasText: 'Harbor Rigging Co' })
    .filter({ hasText: /Payment/ });

test('refund an online payment in part, then the rest', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  await enableTestProvider(request, headers);
  const { invoiceId } = await paidOnline(request, headers);
  expect(await invoiceDue(request, headers, invoiceId)).toBe(0);

  // Provider not set up (stubbed answer): the action is shown but disabled.
  await page.route('**/api/ob/payments/intents?*', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const i of body.data ?? []) i.provider_enabled = false;
    await route.fulfill({ response: res, json: body });
  });
  await page.goto('/sales/all');
  await expect(paymentRow(page).getByRole('button', { name: 'Refund' })).toBeDisabled();
  await page.unroute('**/api/ob/payments/intents?*');

  // Partial refund of 50.
  await page.reload();
  await paymentRow(page).getByRole('button', { name: 'Refund' }).click();
  const dialog = page.getByRole('dialog', { name: 'Refund online payment' });
  await expect(dialog.getByLabel('Amount')).toHaveValue('200.00');
  await dialog.getByLabel('Amount').fill('50');
  await dialog.getByLabel('Reason (optional)').fill('One panel was not repaired');
  await dialog.getByRole('button', { name: 'Refund $50.00' }).click();
  await expect(page.getByText(/^Refund of \$50\.00 sent/)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect.poll(() => invoiceDue(request, headers, invoiceId)).toBe(50);

  // Still refundable: 150, with the first refund in the history.
  await paymentRow(page).getByRole('button', { name: 'Refund' }).click();
  await expect(dialog.getByTestId('refundable')).toHaveText('$150.00');
  await expect(dialog.getByRole('table', { name: 'Refunds so far' })).toContainText('$50.00');
  await expect(dialog.getByLabel('Amount')).toHaveValue('150.00');
  await dialog.getByRole('button', { name: 'Refund $150.00' }).click();
  await expect(page.getByText(/^Refund of \$150\.00 sent/)).toBeVisible();
  await expect.poll(() => invoiceDue(request, headers, invoiceId)).toBe(200);

  // Nothing left to refund: the action is gone.
  await page.reload();
  await expect(paymentRow(page)).toBeVisible();
  await expect(paymentRow(page).getByRole('button', { name: /Refund/ })).toHaveCount(0);

  // M7e: the fee of the fully refunded payment can still be opened and voided.
  await paymentRow(page).getByRole('button', { name: 'Processing fee' }).click();
  const feeDialog = page.getByRole('dialog', { name: 'Processing fee' });
  await expect(feeDialog.getByTestId('fee-amount')).toHaveText('$3.20');
  await expect(feeDialog.getByTestId('fee-status')).toHaveText('Recorded as an expense');
  await feeDialog.getByLabel('Reason (optional)').fill('Provider waived the fee');
  await feeDialog.getByRole('button', { name: 'Void fee' }).click();
  await expect(page.getByText('Processing fee voided')).toBeVisible();
  await expect(feeDialog).toBeHidden();
  await paymentRow(page).getByRole('button', { name: 'Processing fee' }).click();
  await expect(feeDialog.getByTestId('fee-status')).toHaveText(/^Voided on \d{2}\/\d{2}\/\d{4}$/);
  await expect(feeDialog).toContainText('Provider waived the fee');
  await expect(feeDialog.getByRole('button', { name: 'Void fee' })).toHaveCount(0);
});
