import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M7b tenant isolation, both ways: two companies. Each company has its own database, so ids restart at 1 in each.
 * The test therefore builds ids that exist in ONLY one company (extra customers and invoices first, and a deleted
 * draft estimate) and checks, in both directions: the other company's session cannot read, share or turn off a
 * document (404); the other company's portal token cannot open an invoice or estimate (404, never 403); a portal
 * request sent with the other company's organization-id header still shows only the token's own company; and no
 * portal page, summary or statement shows the other company's customers, invoice numbers or tokens. This replaces
 * the quarantined "two-org isolation" block of packages/server/test/ob-portal.e2e-spec.ts. Invented names only.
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

const accountsCache = new WeakMap<Headers, string>();
/** The company's service income account id. */
async function incomeAccount(request: APIRequestContext, headers: Headers) {
  const cached = accountsCache.get(headers);
  if (cached) return cached;
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const id = String(accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income').id);
  accountsCache.set(headers, id);
  return id;
}

const newCustomer = async (request: APIRequestContext, headers: Headers, name: string) =>
  idOf(
    await json(
      await request.post('/api/customers', {
        headers,
        data: { customer_type: 'business', display_name: name, currency_code: 'USD' },
      }),
      'customer',
    ),
  );

/**
 * Creates a customer with `count` sent invoices numbered `${prefix}-1..count` (unique per company, so one company's
 * numbers never appear by chance in the other's) and returns the LAST invoice (the highest id).
 */
async function customerWithInvoice(
  request: APIRequestContext,
  headers: Headers,
  name: string,
  rate: number,
  prefix: string,
  count = 1,
) {
  const item = await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: `${name} service`,
        type: 'service',
        sellable: true,
        sell_price: rate,
        sell_account_id: await incomeAccount(request, headers),
      },
    }),
    'item',
  );
  const customerId = await newCustomer(request, headers, name);
  const invoiceNos: string[] = [];
  let invoiceId = '';
  for (let i = 1; i <= count; i++) {
    const invoice = await json(
      await request.post('/api/sale-invoices', {
        headers,
        data: {
          customer_id: customerId,
          invoice_no: `${prefix}-${i}`,
          invoice_date: today(),
          due_date: today(),
          delivered: true,
          entries: [{ index: 1, item_id: idOf(item), rate, quantity: 1 }],
        },
      }),
      'invoice',
    );
    invoiceId = idOf(invoice);
    invoiceNos.push(`${prefix}-${i}`);
  }
  const detail = await json(
    await request.get(`/api/sale-invoices/${invoiceId}`, { headers }),
    'invoice detail',
  );
  const d = detail.data ?? detail.sale_invoice ?? detail;
  expect(String(d.invoice_no)).toBe(invoiceNos[count - 1]);
  return { customerId, itemId: idOf(item), invoiceId, invoiceNo: String(d.invoice_no), invoiceNos };
}

/** Creates an estimate; `send` delivers it (a sent estimate is what the portal shows). */
async function estimateFor(
  request: APIRequestContext,
  headers: Headers,
  customerId: string,
  itemId: string,
  estimateNumber: string,
  send = true,
) {
  const estimate = await json(
    await request.post('/api/sale-estimates', {
      headers,
      data: {
        customer_id: customerId,
        estimate_number: estimateNumber,
        estimate_date: today(),
        expiration_date: today(),
        entries: [{ index: 1, item_id: itemId, rate: 50, quantity: 1 }],
      },
    }),
    'estimate',
  );
  const id = idOf(estimate);
  if (send)
    await json(await request.post(`/api/sale-estimates/${id}/deliver`, { headers }), 'deliver estimate');
  return id;
}

const portalLink = async (request: APIRequestContext, headers: Headers, customerId: string) =>
  (
    await json(
      await request.post(`/api/ob/customers/${customerId}/portal-link`, { headers, data: {} }),
      'portal link',
    )
  ).token as string;

/**
 * A PDF (statement or invoice) needs Gotenberg: 200, or the known PDF-unavailable 503. In strict mode
 * (`E2E_REQUIRE_PDF=1`, CI) the 503 fails.
 */
async function expectStatementPdfOrUnavailable(res: Res) {
  if (res.status() === 503 && process.env.E2E_REQUIRE_PDF !== '1') {
    expect(await res.text()).toMatch(/PDF_SERVICE_UNAVAILABLE|PDF_RENDER_FAILED/);
    return;
  }
  expect(res.status(), res.url()).toBe(200);
}

/**
 * Turns on the test payment provider for a company. Returns false when the server has it off, so the pay checks
 * that need it are left out (with an annotation); in strict mode (`E2E_REQUIRE_TEST_PROVIDER=1`, CI) that fails.
 */
async function enableTestProvider(request: APIRequestContext, headers: Headers): Promise<boolean> {
  const settings = await json(
    await request.get('/api/ob/payments/settings', { headers }),
    'payment settings',
  );
  const provider = (settings.providers ?? []).find((p: { id: string }) => p.id === 'test');
  if (!provider?.enabled) {
    if (process.env.E2E_REQUIRE_TEST_PROVIDER === '1')
      throw new Error(
        'The test payment provider is off on this server, but E2E_REQUIRE_TEST_PROVIDER=1 requires it.',
      );
    test.info().annotations.push({
      type: 'skipped assertion',
      description:
        'The test payment provider is off on this server, so the pay positive control did not run.',
    });
    return false;
  }
  await json(
    await request.put('/api/ob/payments/settings', {
      headers,
      data: { provider: 'test', default_card: true, default_bank: true, allow_partial: true },
    }),
    'save payment settings',
  );
  return true;
}

test('one company cannot reach another company’s invoices or portal', async ({ request, browser }) => {
  // Two companies, each with its own browser context (newCompany stores the session in the page).
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA: Page = await ctxA.newPage();
  const pageB: Page = await ctxB.newPage();
  const { headers: a } = await newCompany(request, pageA);
  const { headers: b } = await newCompany(request, pageB);
  const canPay = (await enableTestProvider(request, a)) && (await enableTestProvider(request, b));

  // A: a spare customer first, then Northwind with three invoices, so A's customer and last invoice ids exist only
  // in A. B: one customer, one invoice.
  await newCustomer(request, a, 'Elmwood Spare Co');
  const docA = await customerWithInvoice(request, a, 'Northwind Glassworks', 900, 'NWG', 3);
  const docB = await customerWithInvoice(request, b, 'Southgate Bakery', 120, 'SGB');
  expect(Number(docA.customerId)).toBeGreaterThan(Number(docB.customerId));
  expect(Number(docA.invoiceId)).toBeGreaterThan(Number(docB.invoiceId));
  // Sanity: B really has no invoice with A's id (the upstream route answers 400 or 404 for a missing invoice).
  const missingInB = await request.get(`/api/sale-invoices/${docA.invoiceId}`, { headers: b });
  expect([400, 404]).toContain(missingInB.status());

  // Estimates with ids that don't overlap: A's is id 1; B deletes a draft first, so B's sent estimate is id 2.
  const estA = await estimateFor(request, a, docA.customerId, docA.itemId, 'NWG-E1');
  const draftB = await estimateFor(request, b, docB.customerId, docB.itemId, 'SGB-E0', false);
  await json(await request.delete(`/api/sale-estimates/${draftB}`, { headers: b }), 'delete draft estimate');
  const estB = await estimateFor(request, b, docB.customerId, docB.itemId, 'SGB-E1');
  expect(estA).not.toBe(estB);
  expect([400, 404]).toContain((await request.get(`/api/sale-estimates/${estA}`, { headers: b })).status());
  expect([400, 404]).toContain((await request.get(`/api/sale-estimates/${estB}`, { headers: a })).status());

  const shareA = await json(
    await request.post(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: a, data: {} }),
    'share A',
  );
  expect(shareA.token).toBeTruthy();
  const tokenA = await portalLink(request, a, docA.customerId);
  const secretsOfA = [
    'Northwind Glassworks',
    'Elmwood Spare Co',
    ...docA.invoiceNos,
    'NWG-E1',
    shareA.token,
    tokenA,
  ];
  const leaksNothingOfA = async (res: Res) => {
    const text = await res.text();
    for (const secret of secretsOfA) expect(text, res.url()).not.toContain(secret);
  };

  // B's own session against A-only ids: 404 (no such row in B) and nothing of A in the body.
  for (const res of [
    await request.get(`/api/ob/invoices/${docA.invoiceId}/payment-options`, { headers: b }),
    await request.post(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: b, data: {} }),
    await request.delete(`/api/ob/invoices/${docA.invoiceId}/share-link`, { headers: b }),
    await request.post(`/api/ob/customers/${docA.customerId}/portal-link`, { headers: b, data: {} }),
  ]) {
    expect(res.status(), res.url()).toBe(404);
    await leaksNothingOfA(res);
  }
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
  // M7e: B's token cannot record a view of A's invoice either, and A's invoice has no view.
  for (const headers of [{}, b]) {
    const viewed = await request.post(`/api/ob/public/portal/${tokenB}/invoices/${docA.invoiceId}/viewed`, {
      headers,
    });
    expect(viewed.status(), viewed.url()).toBe(404);
    await leaksNothingOfA(viewed);
  }
  const viewsOfA = async () => {
    const body = await json(
      await request.get(`/api/ob/invoices/views?ids=${docA.invoiceId}`, { headers: a }),
      'views of A',
    );
    const row = (body.data ?? []).find(
      (v: { invoice_id: unknown }) => String(v.invoice_id) === docA.invoiceId,
    );
    return Number(row?.view_count ?? 0);
  };
  expect(await viewsOfA()).toBe(0);

  // The other direction. B gets a spare customer, then Southgate Annex with three invoices, so B's annex customer
  // (id 3) and its last invoice (id 4) exist only in B.
  await newCustomer(request, b, 'Southgate Spare Co');
  const annexB = await customerWithInvoice(request, b, 'Southgate Annex', 75, 'SGA', 3);
  expect(Number(annexB.customerId)).toBeGreaterThan(Number(docA.customerId));
  expect(Number(annexB.invoiceId)).toBeGreaterThan(Number(docA.invoiceId));
  expect([400, 404]).toContain(
    (await request.get(`/api/sale-invoices/${annexB.invoiceId}`, { headers: a })).status(),
  );
  const secretsOfB = [
    'Southgate Bakery',
    'Southgate Annex',
    'Southgate Spare Co',
    ...docB.invoiceNos,
    ...annexB.invoiceNos,
    'SGB-E0',
    'SGB-E1',
    tokenB,
  ];
  const leaksNothingOfB = async (res: Res) => {
    const text = await res.text();
    for (const secret of secretsOfB) expect(text, res.url()).not.toContain(secret);
  };

  // A's own session against B-only ids: 404.
  for (const res of [
    await request.get(`/api/ob/invoices/${annexB.invoiceId}/payment-options`, { headers: a }),
    await request.post(`/api/ob/invoices/${annexB.invoiceId}/share-link`, { headers: a, data: {} }),
    await request.delete(`/api/ob/invoices/${annexB.invoiceId}/share-link`, { headers: a }),
    await request.post(`/api/ob/customers/${annexB.customerId}/portal-link`, { headers: a, data: {} }),
  ]) {
    expect(res.status(), res.url()).toBe(404);
    await leaksNothingOfB(res);
  }
  // A's portal token (alone and with A's session) cannot open B's invoice id.
  for (const headers of [{}, a]) {
    for (const suffix of ['', '/pdf']) {
      const res = await request.get(`/api/ob/public/portal/${tokenA}/invoices/${annexB.invoiceId}${suffix}`, {
        headers,
      });
      expect(res.status(), res.url()).toBe(404);
      await leaksNothingOfB(res);
    }
    const pay = await request.post(`/api/ob/public/portal/${tokenA}/invoices/${annexB.invoiceId}/pay`, {
      headers,
      data: { amount: '1.00', method: 'card' },
    });
    expect(pay.status()).toBe(404);
    await leaksNothingOfB(pay);
  }
  for (const headers of [{}, a]) {
    const viewed = await request.post(`/api/ob/public/portal/${tokenA}/invoices/${annexB.invoiceId}/viewed`, {
      headers,
    });
    expect(viewed.status(), viewed.url()).toBe(404);
    await leaksNothingOfB(viewed);
  }

  // Mismatched organization-id header, both ways: the public portal takes the company from the token only.
  const mismatched = [
    {
      token: tokenA,
      own: docA,
      ownEst: estA,
      ownName: 'Northwind Glassworks',
      other: b,
      leaks: leaksNothingOfB,
    },
    { token: tokenB, own: docB, ownEst: estB, ownName: 'Southgate Bakery', other: a, leaks: leaksNothingOfA },
  ];
  /** Starting a checkout on the token's own invoice: 200 with a test checkout reference when the provider is on. */
  const expectCheckout = async (res: Res) => {
    if (!canPay) {
      // Provider off: refused as not payable (400), never a 404 from the header.
      expect(res.status(), res.url()).toBe(400);
      return;
    }
    expect(res.status(), res.url()).toBe(200);
    const body = await res.json();
    expect(String(body.redirect_url)).toMatch(/\/pay\/test\/.+/);
    expect(body.public_ref).toBeTruthy();
  };
  // Positive control (B5): with no extra headers, the token's own invoice starts a checkout.
  for (const m of mismatched) {
    await expectCheckout(
      await request.post(`/api/ob/public/portal/${m.token}/invoices/${m.own.invoiceId}/pay`, {
        data: { amount: '1.00', method: 'card' },
      }),
    );
  }
  for (const m of mismatched) {
    for (const headers of [m.other, { 'organization-id': m.other['organization-id'] }]) {
      const view = await request.get(`/api/ob/public/portal/${m.token}`, { headers });
      expect(view.status(), view.url()).toBe(200);
      const viewText = await view.text();
      expect(viewText).toContain(m.ownName);
      expect(viewText).toContain(m.own.invoiceNo);
      await m.leaks(view);
      const one = await request.get(`/api/ob/public/portal/${m.token}/invoices/${m.own.invoiceId}`, {
        headers,
      });
      expect(one.status(), one.url()).toBe(200);
      expect(await one.text()).toContain(m.own.invoiceNo);
      await m.leaks(one);
      // B5: the PDF, pay, estimate and view routes also ignore the other company's header.
      const base = `/api/ob/public/portal/${m.token}`;
      const pdf = await request.get(`${base}/invoices/${m.own.invoiceId}/pdf`, { headers });
      await expectStatementPdfOrUnavailable(pdf);
      const pay = await request.post(`${base}/invoices/${m.own.invoiceId}/pay`, {
        headers,
        data: { amount: '1.00', method: 'card' },
      });
      await expectCheckout(pay);
      await m.leaks(pay);
      const est = await request.get(`${base}/estimates/${m.ownEst}`, { headers });
      expect(est.status(), est.url()).toBe(200);
      await m.leaks(est);
      const viewed = await request.post(`${base}/invoices/${m.own.invoiceId}/viewed`, { headers });
      expect(viewed.status(), viewed.url()).toBe(204);
    }
  }

  // Estimates, both ways: own estimate 200; the other company's token on that id 404 for view, accept and decline.
  for (const [own, ownEst, other, otherEst, leaks] of [
    [tokenA, estA, tokenB, estB, leaksNothingOfB],
    [tokenB, estB, tokenA, estA, leaksNothingOfA],
  ] as const) {
    expect((await request.get(`/api/ob/public/portal/${own}/estimates/${ownEst}`)).status()).toBe(200);
    for (const res of [
      await request.get(`/api/ob/public/portal/${own}/estimates/${otherEst}`),
      await request.post(`/api/ob/public/portal/${own}/estimates/${otherEst}/accept`, {
        data: { name: 'Pat Example' },
      }),
      await request.post(`/api/ob/public/portal/${own}/estimates/${otherEst}/decline`, {
        data: { name: 'Pat Example' },
      }),
    ]) {
      expect(res.status(), res.url()).toBe(404);
      await leaks(res);
    }
    // The other company's estimate is untouched and still opens with its own token.
    expect((await request.get(`/api/ob/public/portal/${other}/estimates/${otherEst}`)).status()).toBe(200);
  }

  // Statement summary, both ways: none of the other company's invoice numbers or names.
  await leaksNothingOfB(await request.get(`/api/ob/public/portal/${tokenA}`));
  await leaksNothingOfA(await request.get(`/api/ob/public/portal/${tokenB}`));
  await expectStatementPdfOrUnavailable(await request.get(`/api/ob/public/portal/${tokenA}/statement/pdf`));
  await expectStatementPdfOrUnavailable(await request.get(`/api/ob/public/portal/${tokenB}/statement/pdf`));

  // After all of B's attempts, A's invoice is still listed in A's portal.
  const summaryA = await request.get(`/api/ob/public/portal/${tokenA}`);
  expect(summaryA.status()).toBe(200);
  expect(await summaryA.text()).toContain(docA.invoiceNo);

  // Portal pages: each lists only its own company's documents.
  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await anon.newPage();
  await p.goto(`/portal/${tokenB}`);
  await expect(p.getByRole('heading', { name: 'Southgate Bakery' })).toBeVisible();
  await expect(p.getByRole('link', { name: docB.invoiceNo, exact: true })).toBeVisible();
  await expect(p.getByText('Northwind Glassworks')).toHaveCount(0);
  await p.goto(`/portal/${tokenA}`);
  await expect(p.getByRole('heading', { name: 'Northwind Glassworks' })).toBeVisible();
  await expect(p.getByRole('link', { name: docA.invoiceNo, exact: true })).toBeVisible();
  await expect(p.getByText(/Southgate/)).toHaveCount(0);
  for (const no of annexB.invoiceNos) await expect(p.getByText(no, { exact: true })).toHaveCount(0);

  await Promise.all([anon.close(), ctxA.close(), ctxB.close()]);
});
