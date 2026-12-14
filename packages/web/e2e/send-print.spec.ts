import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M8 P3 send and print against a live engine (design/m8-p3-send-print.md). Invented names only.
 *
 * - Print or Preview: skipped when the engine's PDF service (Gotenberg) does not answer.
 * - Send: when the server has SMTP set up the mail is sent; with `E2E_MAILPIT_URL` (a Mailpit the server sends
 *   to) the test also checks the mailbox and the "Sent" badge. Without SMTP it checks the dialog says so.
 */
test.setTimeout(300_000);

type Headers = Record<string, string>;
const CUSTOMER_EMAIL = 'billing@tidewater-kayaks.example';
const MAILPIT = process.env.E2E_MAILPIT_URL?.replace(/\/$/, '');

const json = async (res: Awaited<ReturnType<APIRequestContext['get']>>, what: string) => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return res.json();
};

const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

async function seed(request: APIRequestContext, headers: Headers) {
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts = Array.isArray(raw) ? raw : (raw.accounts ?? raw.data);
  const income = accounts.find((a: { slug: string }) => a.slug === 'sales-of-service-income');
  await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Kayak rental',
        type: 'service',
        sellable: true,
        sell_price: 150,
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
        display_name: 'Tidewater Kayaks',
        company_name: 'Tidewater Kayaks',
        currency_code: 'USD',
        email: CUSTOMER_EMAIL,
      },
    }),
    'customer',
  );
  return String(customer.id ?? customer.data?.id);
}

const pdfAvailable = async (request: APIRequestContext, headers: Headers, path: string) => {
  const res = await request.get(path, { headers: { ...headers, accept: 'application/pdf' } });
  return res.ok() && (res.headers()['content-type'] ?? '').includes('application/pdf');
};

/** Without the PDF service the print step is skipped, except in CI strict mode (`E2E_REQUIRE_PDF=1`). */
const pdfMissing = () => {
  if (process.env.E2E_REQUIRE_PDF === '1') throw new Error('PDF service unavailable (E2E_REQUIRE_PDF=1)');
  test.info().annotations.push({ type: 'skip', description: 'PDF service unavailable: print not checked' });
};

const mailConfigured = async (request: APIRequestContext, headers: Headers) =>
  (await json(await request.get('/api/ob/mail/status', { headers }), 'mail status')).configured as boolean;

/** Waits for a message to `to` whose subject contains `subject` in Mailpit; returns it. */
async function mailpitMessage(request: APIRequestContext, to: string, subject: string) {
  for (let i = 0; i < 30; i++) {
    const res = await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const list = res.ok() ? await res.json() : { messages: [] };
    const hit = (list.messages ?? []).find((m: { Subject: string }) => m.Subject.includes(subject));
    if (hit) return hit as { ID: string; Subject: string; Attachments: number };
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no mail to ${to} with "${subject}" in Mailpit`);
}

/**
 * Print or Preview: a tab opens and the engine answers the form request with a PDF. (Headless Chromium downloads
 * a PDF instead of showing it, so the tab URL is not checked.)
 */
async function checkPrint(page: Page, docPath: string) {
  const popup = page.waitForEvent('popup');
  const pdf = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === docPath &&
      r.request().headers()['accept'] === 'application/pdf' &&
      (r.headers()['content-type'] ?? '').includes('application/pdf'),
    { timeout: 60_000 },
  );
  await page.getByRole('button', { name: 'Print or Preview' }).click();
  const tab = await popup;
  const res = await pdf;
  // Status and type only: the page reads the PDF as a blob, so Playwright sees an empty body here.
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');
  await tab.close();
}

test('invoice: print or preview, save and send, shows as sent', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const customerId = await seed(request, headers);
  const configured = await mailConfigured(request, headers);

  // New invoice → Save and send: saves, then the email dialog opens on the invoice's own page.
  await page.goto(`/invoices/new?customerId=${customerId}`);
  await pick(page, 'Product or service, line 1', 'Kayak rental');
  await page.getByRole('button', { name: 'Save and send' }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceId = page.url().split('/').pop()!;
  const dialog = page.getByRole('dialog', { name: /^Send invoice/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('To')).toHaveValue(CUSTOMER_EMAIL);
  await expect(dialog.getByLabel('Subject')).not.toHaveValue('');
  await expect(dialog.getByRole('checkbox', { name: /Attach PDF/ })).toBeChecked();

  if (!configured) {
    await expect(dialog.getByText(/Email is not set up on this server/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Send' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  } else {
    await dialog.getByLabel('Subject').fill('Your kayak rental invoice');
    await dialog.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/is on its way to billing@tidewater-kayaks\.example/)).toBeVisible();
    if (MAILPIT) {
      const msg = await mailpitMessage(request, CUSTOMER_EMAIL, 'Your kayak rental invoice');
      expect(msg.Attachments).toBeGreaterThan(0);
      // The engine sends from a queue, so the sent record can land after the mail: reload until "Sent" shows.
      await expect(async () => {
        await page.reload();
        await expect(page.getByText(/^Sent \d/)).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 60_000, intervals: [1_000, 2_000, 5_000] });
      await page.goto('/invoices');
      await expect(
        page
          .getByRole('row')
          .filter({ hasText: 'Tidewater Kayaks' })
          .getByText(/^Sent /),
      ).toBeVisible();
      await page.goto(`/invoices/${invoiceId}`);
    }
  }

  // Print or Preview opens the engine PDF (needs Gotenberg).
  if (await pdfAvailable(request, headers, `/api/sale-invoices/${invoiceId}`))
    await checkPrint(page, `/api/sale-invoices/${invoiceId}`);
  else pdfMissing();
});

test('estimate: print or preview and save and send', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  await seed(request, headers);
  await page.goto('/estimates/new');
  await pick(page, 'Customer', 'Tidewater Kayaks');
  await pick(page, 'Product or service, line 1', 'Kayak rental');
  await page.getByRole('button', { name: 'More save options' }).click();
  await page.getByRole('menuitem', { name: 'Save and send' }).click();
  await expect(page).toHaveURL(/\/estimates\/\d+$/);
  const estimateId = page.url().split('/').pop()!;
  const dialog = page.getByRole('dialog', { name: /^Send estimate/ });
  await expect(dialog.getByLabel('To')).toHaveValue(CUSTOMER_EMAIL);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  if (await pdfAvailable(request, headers, `/api/sale-estimates/${estimateId}`))
    await checkPrint(page, `/api/sale-estimates/${estimateId}`);
  else pdfMissing();
});

test('statement: save and send emails the customer', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const customerId = await seed(request, headers);
  const configured = await mailConfigured(request, headers);
  await page.goto(`/statements/new?customerId=${customerId}`);
  await expect(page.getByRole('cell', { name: CUSTOMER_EMAIL })).toBeVisible();
  await page.getByRole('button', { name: 'Save and send' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send statement' });
  await expect(dialog.getByText(/Tidewater Kayaks <billing@tidewater-kayaks\.example>/)).toBeVisible();
  if (!configured) {
    await expect(dialog.getByRole('button', { name: 'Send' })).toBeDisabled();
    // The API refuses too, with a clear code.
    const res = await request.post(`/api/ob/customers/${customerId}/statement/mail`, {
      headers,
      data: { to: [CUSTOMER_EMAIL], subject: 'Statement' },
    });
    expect(res.status()).toBe(422);
    expect(await res.text()).toContain('MAIL_NOT_CONFIGURED');
    return;
  }
  if (!MAILPIT) {
    // SMTP is configured but there is no mailbox to read: statement mail is synchronous, so do not send blind.
    test
      .info()
      .annotations.push({ type: 'skip', description: 'E2E_MAILPIT_URL not set: statement not sent' });
    return;
  }
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('1 statement sent.')).toBeVisible({ timeout: 60_000 });
  const msg = await mailpitMessage(request, CUSTOMER_EMAIL, 'Statement');
  expect(msg.Attachments).toBeGreaterThan(0);
});
