import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M7b tenant isolation: two companies. Each company has its own database, so both first invoices are id 1. Company A
 * therefore creates extra invoices first, and the checks use an invoice id that exists ONLY in A (A's id > B's
 * highest). Company B's session cannot read, share or turn off A's invoice; B's portal token cannot open A's invoice
 * id (404, never 403); and nothing B can reach shows A's customer, invoice number or tokens. Mirrors
 * packages/server/test/ob-portal.e2e-spec.ts. Invented names only.
 */
// Two company builds on a busy test stack can take several minutes each.
test.setTimeout(900_000);

type Headers = Record<string, string>;
type Res = Awaited<ReturnType<APIRequestContext['get']>>;
/** Parses a JSON body; an empty body (e.g. POST /sale-estimates/:id/deliver answers 200 with none) gives `{}`. */
const json = async (res: Res, what: string) => {
  const text = await res.text();
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${text}`);
  return text.trim() ? JSON.parse(text) : {};
};
const idOf = (body: { id?: unknown; data?: { id?: unknown } }) => String(body.id ?? body.data?.id);
/** The company's today (newCompany builds companies in America/New_York), never the UTC date of a local clock. */
const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

/** Creates a customer with `count` invoices and returns the LAST invoice (the highest id). */
async function customerWithInvoice(
  request: APIRequestContext,
  headers: Headers,
  name: string,
  rate: number,
  count = 1,
) {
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
  let invoiceId = '';
  for (let i = 0; i < count; i++) {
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
    invoiceId = idOf(invoice);
  }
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

  // A gets three invoices, B one, so A's last invoice id exists only in A.
  const docA = await customerWithInvoice(request, a, 'Northwind Glassworks', 900, 3);
  const docB = await customerWithInvoice(request, b, 'Southgate Bakery', 120);
  expect(Number(docA.invoiceId)).toBeGreaterThan(Number(docB.invoiceId));
  // Sanity: B really has no invoice with A's id (the upstream route answers 400 or 404 for a missing invoice).
  const missingInB = await request.get(`/api/sale-invoices/${docA.invoiceId}`, { headers: b });
  expect([400, 404]).toContain(missingInB.status());

  const shareA = await json(
    await request.post(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: a, data: {} }),
    'share A',
  );
  expect(shareA.token).toBeTruthy();
  const tokenA = await portalLink(request, a, docA.customerId);
  const secretsOfA = ['Northwind Glassworks', docA.invoiceNo, shareA.token as string, tokenA];
  const leaksNothingOfA = async (res: Res) => {
    const text = await res.text();
    for (const secret of secretsOfA) expect(text).not.toContain(secret);
  };

  // B's own session against A's invoice id: 404 (no such row in B) and nothing of A in the body.
  for (const res of [
    await request.get(`/api/ob/invoices/${docA.invoiceId}/payment-options`, { headers: b }),
    await request.post(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: b, data: {} }),
    await request.delete(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: b }),
    await request.post(`/api/ob/customers/${docA.customerId}/portal-link`, { headers: b, data: {} }),
  ]) {
    if (res.url().includes('/customers/') && docA.customerId === docB.customerId) {
      // Both companies' first customer can share an id; B then gets its OWN customer's link, never A's.
      await leaksNothingOfA(res);
      continue;
    }
    expect(res.status(), res.url()).toBe(404);
    await leaksNothingOfA(res);
  }
  // B's portal link is made only now: when both first customers share an id, B's POST above made (and
  // rotated) a link for B's OWN customer, which turns off any earlier B link.
  const tokenB = await portalLink(request, b, docB.customerId);
  expect(tokenA).not.toBe(tokenB);
  // A's links still work after B's attempts to turn them off.
  expect((await request.get(`/api/ob/public/invoices/${shareA.token}`)).status()).toBe(200);
  expect((await request.get(`/api/ob/public/portal/${tokenA}`)).status()).toBe(200);

  // Control: B's portal token opens B's own invoice, so the 404s below are about the tenant, not the route.
  expect((await request.get(`/api/ob/public/portal/${tokenB}/invoices/${docB.invoiceId}`)).status()).toBe(
    200,
  );
  // B's portal token (sent with B's session too) cannot open A's invoice id: 404, never 403 (no existence oracle).
  for (const headers of [{}, b]) {
    for (const suffix of ['', '/pdf']) {
      const res = await request.get(`/api/ob/public/portal/${tokenB}/invoices/${docA.invoiceId}${suffix}`, {
        headers,
      });
      expect(res.status(), res.url()).toBe(404);
      await leaksNothingOfA(res);
    }
    const pay = await request.post(`/api/ob/public/portal/${tokenB}/invoices/${docA.invoiceId}/pay`, {
      headers,
      data: { amount: '1.00', method: 'card' },
    });
    expect(pay.status()).toBe(404);
    await leaksNothingOfA(pay);
  }

  // B's portal page and API list only B's documents.
  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await anon.newPage();
  await p.goto(`/portal/${tokenB}`);
  await expect(p.getByRole('heading', { name: 'Southgate Bakery' })).toBeVisible();
  await expect(p.getByRole('link', { name: docB.invoiceNo, exact: true })).toBeVisible();
  await expect(p.getByText('Northwind Glassworks')).toHaveCount(0);
  await leaksNothingOfA(await request.get(`/api/ob/public/portal/${tokenB}`, { headers: b }));

  await Promise.all([anon.close(), ctxA.close(), ctxB.close()]);
});
