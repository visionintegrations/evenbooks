import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M7b tenant isolation: two companies. Company A shares an invoice and a customer portal link. Company B's session
 * cannot read A's invoice payment options or share link, B's portal token cannot open A's invoice id, and B's
 * portal page never shows A's invoice number. Invented names only.
 */
test.setTimeout(600_000);

type Headers = Record<string, string>;
type Res = Awaited<ReturnType<APIRequestContext['get']>>;
const json = async (res: Res, what: string) => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return res.json();
};
const idOf = (body: { id?: unknown; data?: { id?: unknown } }) => String(body.id ?? body.data?.id);
const today = () => new Date().toISOString().slice(0, 10);

async function customerWithInvoice(request: APIRequestContext, headers: Headers, name: string, rate: number) {
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  const item = await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: `${name} service`,
        type: 'service',
        sellable: true,
        sell_price: rate,
        sell_account_id: income.id,
      },
    }),
    'item',
  );
  const customer = await json(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: name, currency_code: 'USD' },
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
        entries: [{ index: 1, item_id: idOf(item), rate, quantity: 1 }],
      },
    }),
    'invoice',
  );
  const invoiceId = idOf(invoice);
  const detail = await json(
    await request.get(`/api/sale-invoices/${invoiceId}`, { headers }),
    'invoice detail',
  );
  const d = detail.data ?? detail.sale_invoice ?? detail;
  return { customerId, invoiceId, invoiceNo: String(d.invoice_no) };
}

const portalLink = async (request: APIRequestContext, headers: Headers, customerId: string) =>
  (
    await json(
      await request.post(`/api/ob/customers/${customerId}/portal-link`, { headers, data: {} }),
      'portal link',
    )
  ).token as string;

test('one company cannot reach another company’s invoices or portal', async ({ request, browser }) => {
  // Two companies, each with its own browser context (newCompany stores the session in the page).
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA: Page = await ctxA.newPage();
  const pageB: Page = await ctxB.newPage();
  const { headers: a } = await newCompany(request, pageA);
  const { headers: b } = await newCompany(request, pageB);

  const docA = await customerWithInvoice(request, a, 'Northwind Glassworks', 900);
  const docB = await customerWithInvoice(request, b, 'Southgate Bakery', 120);

  const shareA = await json(
    await request.post(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: a, data: {} }),
    'share A',
  );
  expect(shareA.token).toBeTruthy();
  const tokenA = await portalLink(request, a, docA.customerId);
  const tokenB = await portalLink(request, b, docB.customerId);
  expect(tokenA).not.toBe(tokenB);

  // B's session against A's invoice id.
  const denied = (status: number) => status === 404 || status === 403;
  expect(
    denied(
      (await request.get(`/api/ob/invoices/${docA.invoiceId}/payment-options`, { headers: b })).status(),
    ),
  ).toBe(true);
  expect(
    denied(
      (
        await request.post(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: b, data: {} })
      ).status(),
    ),
  ).toBe(true);
  expect(
    denied((await request.delete(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: b })).status()),
  ).toBe(true);
  // A's link still works after B's attempt to turn it off.
  expect((await request.get(`/api/ob/public/invoices/${shareA.token}`)).status()).toBe(200);

  // B's portal token cannot open A's invoice (no existence oracle: 404, never 403).
  for (const suffix of ['', '/pdf']) {
    const res = await request.get(`/api/ob/public/portal/${tokenB}/invoices/${docA.invoiceId}${suffix}`);
    expect(res.status()).toBe(404);
  }
  const pay = await request.post(`/api/ob/public/portal/${tokenB}/invoices/${docA.invoiceId}/pay`, {
    data: { amount: '1.00', method: 'card' },
  });
  expect(pay.status()).toBe(404);

  // B's portal page lists only B's documents.
  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await anon.newPage();
  await p.goto(`/portal/${tokenB}`);
  await expect(p.getByRole('heading', { name: 'Southgate Bakery' })).toBeVisible();
  await expect(p.getByRole('link', { name: docB.invoiceNo, exact: true })).toBeVisible();
  if (docA.invoiceNo !== docB.invoiceNo) {
    await expect(p.getByText(docA.invoiceNo, { exact: true })).toHaveCount(0);
  }
  await expect(p.getByText('Northwind Glassworks')).toHaveCount(0);
  const body = await json(await request.get(`/api/ob/public/portal/${tokenB}`), 'portal B');
  expect(JSON.stringify(body)).not.toContain('Northwind Glassworks');

  await Promise.all([anon.close(), ctxA.close(), ctxB.close()]);
});
