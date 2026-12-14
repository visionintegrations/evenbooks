import { expect, test, type APIRequestContext } from '@playwright/test';
import { newCompany } from './session';

/**
 * M7b customer portal and online payments against a live engine with the test payment provider on
 * (OB_PAYMENTS_TEST_PROVIDER=true): share an invoice link, open it signed out, download the PDF, pay through the
 * test checkout and come back to "Payment received" with the invoice paid; the customer portal tabs; accepting an
 * estimate through the portal; a turned-off link shows the friendly page. Invented names only.
 */
// Building a company on a busy test stack alone can take minutes.
test.setTimeout(600_000);

type Headers = Record<string, string>;
type Res = Awaited<ReturnType<APIRequestContext['get']>>;
/** Parses a JSON body; an empty body (e.g. POST /sale-estimates/:id/deliver answers 200 with none) gives `{}`. */
const json = async (res: Res, what: string) => {
  const text = await res.text();
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${text}`);
  return text.trim() ? JSON.parse(text) : {};
};
/**
 * Checks a PDF download. When the server reports that its PDF service is unavailable (503
 * PDF_SERVICE_UNAVAILABLE, or PDF_RENDER_FAILED from the statement service, e.g. no Gotenberg on a test stack) only this assertion is skipped,
 * with an annotation on the test; any other answer must be a 200 PDF.
 */
async function expectPdf(res: Res, what: string) {
  if (res.status() === 503 && /PDF_SERVICE_UNAVAILABLE|PDF_RENDER_FAILED/.test(await res.text())) {
    // M7e strict mode (CI): a missing PDF service is a failure, not a skipped assertion.
    if (process.env.E2E_REQUIRE_PDF === '1')
      throw new Error(`${what}: the PDF service is unavailable but E2E_REQUIRE_PDF=1 requires it.`);
    test.info().annotations.push({
      type: 'skipped assertion',
      description: `${what}: the server's PDF service is unavailable (PDF_SERVICE_UNAVAILABLE), so the PDF was not checked.`,
    });
    return;
  }
  expect(res.status(), `${what}: ${res.status()}`).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');
}
const idOf = (body: { id?: unknown; data?: { id?: unknown } }) => String(body.id ?? body.data?.id);
/** The company's today (newCompany builds companies in America/New_York), never the UTC date of a local clock. */
const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

async function seed(request: APIRequestContext, headers: Headers) {
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  const item = await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Kiln firing',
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
      data: { customer_type: 'business', display_name: 'Clayworks Cooperative', currency_code: 'USD' },
    }),
    'customer',
  );
  const customerId = idOf(customer);
  const invoice = await json(
    await request.post('/api/sale-invoices', {
      headers,
      data: {
        customer_id: customerId,
        invoice_date: today(),
        due_date: today(),
        delivered: true,
        entries: [{ index: 1, item_id: idOf(item), rate: 200, quantity: 1 }],
      },
    }),
    'invoice',
  );
  return { customerId, itemId: idOf(item), invoiceId: idOf(invoice) };
}

/** Turns on the test provider for this company; skips the test when the server has it off (fails in strict mode). */
async function enableTestProvider(request: APIRequestContext, headers: Headers) {
  const settings = await json(
    await request.get('/api/ob/payments/settings', { headers }),
    'payment settings',
  );
  const test_ = (settings.providers ?? []).find((p: { id: string }) => p.id === 'test');
  // M7e strict mode (CI): a missing test provider fails the test instead of skipping it.
  if (!test_?.enabled && process.env.E2E_REQUIRE_TEST_PROVIDER === '1')
    throw new Error(
      'The test payment provider is off on this server, but E2E_REQUIRE_TEST_PROVIDER=1 requires it.',
    );
  test.skip(!test_?.enabled, 'The test payment provider is off on this server (OB_PAYMENTS_TEST_PROVIDER).');
  await json(
    await request.put('/api/ob/payments/settings', {
      headers,
      data: { provider: 'test', default_card: true, default_bank: true, allow_partial: true },
    }),
    'save payment settings',
  );
}

test('shared invoice link: PDF, pay with the test provider, paid', async ({ page, request, browser }) => {
  const { headers } = await newCompany(request, page);
  await enableTestProvider(request, headers);
  const { invoiceId } = await seed(request, headers);

  // Share link from the invoice form (signed in).
  await page.goto(`/invoices/${invoiceId}`);
  await page.getByRole('button', { name: 'Share link' }).click();
  await page.getByRole('button', { name: 'Create link' }).click();
  const url = await page.getByLabel('Link', { exact: true }).inputValue();
  expect(url).toMatch(/\/invoice\/[^/]+$/);
  const token = url.split('/invoice/')[1]!;

  // The customer: a fresh context with no session. Headless Chromium announces itself as "HeadlessChrome", which the
  // engine ignores as a link scanner (PortalViews.service), so the customer browses with an ordinary desktop UA.
  const customer = await browser.newContext({
    baseURL: page.url().split('/invoices/')[0],
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`,
  });
  const c = await customer.newPage();
  await c.goto(`/invoice/${token}`);
  await expect(c.getByRole('heading', { name: /^Invoice / })).toBeVisible();
  await expect(c.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  await expect(c.getByRole('navigation')).toHaveCount(0);

  // M7e: the signed-out open is a view. The page sends its beacon after ~1.5 s, so poll the signed-in list.
  await expect(async () => {
    await page.goto('/invoices');
    await expect(page.getByTestId('invoice-viewed').first()).toContainText(/^Viewed /, { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });

  await expectPdf(await c.request.get(`/api/ob/public/invoices/${token}/pdf`), 'Invoice PDF');

  await expect(c.getByLabel(/^Amount/)).toHaveValue('200.00');
  await c.getByRole('button', { name: 'Pay now' }).click();
  await expect(c).toHaveURL(/\/pay\/test\//);
  await c.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(c.getByText(/approved/)).toBeVisible();

  // Back to the invoice with the result.
  await expect
    .poll(async () => {
      const body = await json(await c.request.get(`/api/ob/public/invoices/${token}`), 'public invoice');
      return Number(body.invoice.balance_due);
    })
    .toBe(0);
  const intents = await json(
    await request.get(`/api/ob/payments/intents?invoice_id=${invoiceId}`, { headers }),
    'intents',
  );
  const ref = intents.data[0].public_ref;
  await c.goto(`/invoice/${token}?payment=${ref}`);
  await expect(c.getByText('Payment received, thank you.')).toBeVisible();
  await expect(c.getByText('This invoice is paid. Thank you.')).toBeVisible();

  const inv = await json(await request.get(`/api/sale-invoices/${invoiceId}`, { headers }), 'invoice');
  const data = inv.data ?? inv.sale_invoice ?? inv;
  expect(Number(data.due_amount ?? data.balance ?? 0)).toBe(0);
  await customer.close();

  // Turning the link off shows the friendly page.
  await json(await request.delete(`/api/ob/invoices/${invoiceId}/share-link`, { headers }), 'revoke');
  const again = await browser.newContext({ baseURL: page.url().split('/invoices/')[0] });
  const p2 = await again.newPage();
  await p2.goto(`/invoice/${token}`);
  await expect(p2.getByText('This link no longer works')).toBeVisible();
  await again.close();
});

test('customer portal: tabs, statement, estimate accept', async ({ page, request, browser }) => {
  const { headers } = await newCompany(request, page);
  await enableTestProvider(request, headers);
  const { customerId, itemId } = await seed(request, headers);
  const estimate = await json(
    await request.post('/api/sale-estimates', {
      headers,
      data: {
        customer_id: customerId,
        estimate_date: today(),
        expiration_date: today(),
        entries: [{ index: 1, item_id: itemId, rate: 350, quantity: 1 }],
      },
    }),
    'estimate',
  );
  const estimateId = idOf(estimate);
  await json(
    await request.post(`/api/sale-estimates/${estimateId}/deliver`, { headers }),
    'deliver estimate',
  );

  // Share portal link from the customer page.
  await page.goto(`/customers/${customerId}`);
  await page.getByRole('button', { name: 'Share portal link' }).click();
  await page.getByRole('button', { name: 'Create link' }).click();
  const url = await page.getByLabel('Link', { exact: true }).inputValue();
  const token = url.split('/portal/')[1]!;

  const ctx = await browser.newContext({ baseURL: page.url().split('/customers/')[0] });
  const c = await ctx.newPage();
  await c.goto(`/portal/${token}`);
  await expect(c.getByRole('heading', { name: 'Clayworks Cooperative' })).toBeVisible();
  await expect(c.getByRole('tab', { name: /Open invoices \(1\)/ })).toBeVisible();
  await c.getByRole('tab', { name: 'Paid' }).click();
  await expect(c.getByText('No paid invoices in the last 12 months.')).toBeVisible();

  await c.getByRole('tab', { name: 'Statements' }).click();
  const statementHref = await c.getByRole('link', { name: 'Download statement' }).getAttribute('href');
  await expectPdf(await c.request.get(statementHref!), 'Statement PDF');

  await c.getByRole('tab', { name: 'Estimates' }).click();
  await c.getByRole('link', { name: /^EST/ }).first().click();
  await expect(c).toHaveURL(new RegExp(`/portal/${token}/estimates/${estimateId}$`));
  await c.getByLabel('Your name').fill('Robin Potter');
  await c.getByRole('button', { name: 'Accept estimate' }).click();
  await expect(c.getByText(/Accepted by Robin Potter\./)).toBeVisible();

  // Open invoice from the portal shows Pay.
  await c.getByRole('link', { name: '‹ Back to your account' }).click();
  await c
    .getByRole('link', { name: /^View and pay invoice/ })
    .first()
    .click();
  await expect(c.getByRole('button', { name: 'Pay now' })).toBeVisible();
  await ctx.close();

  // Revoked portal link.
  await json(
    await request.delete(`/api/ob/customers/${customerId}/portal-link`, { headers }),
    'revoke portal',
  );
  const ctx2 = await browser.newContext({ baseURL: page.url().split('/customers/')[0] });
  const p2 = await ctx2.newPage();
  await p2.goto(`/portal/${token}`);
  await expect(p2.getByText('This link no longer works')).toBeVisible();
  await ctx2.close();
});
