import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/** M8 P6 find and fix transactions (design/m8-p6-find-fix.md). Invented names only. */

type Headers = Record<string, string>;

const json = async (res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return res.json();
};
const idOf = (r: { id?: number; data?: { id?: number } }) => r.id ?? r.data?.id;

async function seed(request: APIRequestContext, headers: Headers) {
  const today = new Date().toISOString().slice(0, 10);
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts: { id: number; slug: string; account_type: string }[] = Array.isArray(raw)
    ? raw
    : (raw.accounts ?? raw.data);
  const income = accounts.find((a) => a.slug === 'sales-of-service-income')!;
  const bank = accounts.find((a) => a.account_type === 'bank')!;
  const item = idOf(
    await json(
      await request.post('/api/items', {
        headers,
        data: {
          name: 'Garden design hour',
          type: 'service',
          sellable: true,
          sell_price: 50,
          sell_account_id: income.id,
          purchasable: true,
          cost_price: 30,
          cost_account_id: accounts.find((a) => a.slug === 'office-expenses')!.id,
        },
      }),
      'item',
    ),
  );
  const customer = idOf(
    await json(
      await request.post('/api/customers', {
        headers,
        data: { customerType: 'business', displayName: 'Fern Hollow Florist', currencyCode: 'USD' },
      }),
      'customer',
    ),
  );
  const invoice = async (rate: number) => {
    const id = idOf(
      await json(
        await request.post('/api/sale-invoices', {
          headers,
          data: {
            customerId: customer,
            invoiceDate: today,
            dueDate: today,
            delivered: true,
            entries: [{ index: 1, itemId: item, rate, quantity: 1 }],
          },
        }),
        'invoice',
      ),
    );
    const inv = await json(await request.get(`/api/sale-invoices/${id}`, { headers }), 'invoice get');
    return { id: String(id), no: String(inv.invoice_no ?? inv.data?.invoice_no) };
  };
  const invA = await invoice(150);
  const invB = await invoice(40);
  const payment = idOf(
    await json(
      await request.post('/api/payments-received', {
        headers,
        data: {
          customerId: customer,
          paymentDate: today,
          depositAccountId: bank.id,
          paymentReceiveNo: 'P6-PAY-1',
          amount: 100,
          entries: [
            { invoiceId: Number(invA.id), paymentAmount: 60 },
            { invoiceId: Number(invB.id), paymentAmount: 40 },
          ],
        },
      }),
      'payment',
    ),
  );
  const vendor = idOf(
    await json(
      await request.post('/api/vendors', {
        headers,
        data: { displayName: 'Quarry Road Paper', currencyCode: 'USD' },
      }),
      'vendor',
    ),
  );
  const bill = idOf(
    await json(
      await request.post('/api/bills', {
        headers,
        data: {
          vendorId: vendor,
          billDate: today,
          dueDate: today,
          billNumber: 'P6-B-1',
          open: true,
          entries: [{ index: 1, itemId: item, rate: 200, quantity: 1 }],
        },
      }),
      'bill',
    ),
  );
  const billPayment = idOf(
    await json(
      await request.post('/api/bill-payments', {
        headers,
        data: {
          vendorId: vendor,
          paymentAccountId: bank.id,
          paymentDate: today,
          paymentNumber: 'P6-BP-1',
          amount: 120,
          entries: [{ billId: bill, paymentAmount: 120 }],
        },
      }),
      'bill payment',
    ),
  );
  return {
    invA,
    invB,
    payment: String(payment),
    vendor: String(vendor),
    bill: String(bill),
    billPayment: String(billPayment),
  };
}

const due = async (request: APIRequestContext, headers: Headers, path: string) => {
  const r = await json(await request.get(path, { headers }), path);
  return Number(r.due_amount ?? r.data?.due_amount);
};

const search = async (page: Page, text: string) => {
  const box = page.getByRole('combobox', { name: 'Search' });
  await box.click();
  await box.fill(text);
};

test('find and fix: search, edit and void a received payment and a bill payment', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const s = await seed(request, headers);

  // Search finds an invoice by number and opens its form; a payment by its number; a vendor by name.
  await page.goto('/');
  await search(page, s.invA.no);
  await page
    .getByRole('link', { name: new RegExp(`Invoice #${s.invA.no}\\b`) })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${s.invA.id}$`));
  await page.goto('/');
  await search(page, 'P6-PAY-1');
  await page
    .getByRole('link', { name: /P6-PAY-1/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/payments/${s.payment}$`));
  await page.goto('/');
  await search(page, 'Quarry Road');
  await page
    .getByRole('link', { name: /^Quarry Road Paper/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/vendors/${s.vendor}$`));

  // All sales → the payment row opens the payment; re-apply 150.00 all to invoice A.
  await page.goto('/sales/all');
  await page.getByRole('row', { name: /P6-PAY-1/ }).click();
  await expect(page).toHaveURL(new RegExp(`/payments/${s.payment}$`));
  await expect(page.getByLabel(`Payment for invoice ${s.invA.no}`)).toHaveValue('60.00');
  await expect(page.getByLabel(`Payment for invoice ${s.invB.no}`)).toHaveValue('40.00');
  await page.locator('#pay-amount').fill('150.00');
  await page.locator('#pay-amount').blur();
  await expect(page.getByLabel(`Payment for invoice ${s.invA.no}`)).toHaveValue('150.00');
  await expect(page.getByLabel(`Payment for invoice ${s.invB.no}`)).toHaveValue('');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).not.toHaveURL(/\/payments\//);
  expect(await due(request, headers, `/api/sale-invoices/${s.invA.id}`)).toBe(0);
  expect(await due(request, headers, `/api/sale-invoices/${s.invB.id}`)).toBe(40);

  // Void from the form; both invoices open again in full.
  await page.goto(`/payments/${s.payment}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByLabel('Reason (optional)').fill('Applied to the wrong invoice');
  await page.getByRole('button', { name: 'Void payment' }).click();
  await expect(page.getByText('Voided', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save and close' })).toHaveCount(0);
  expect(await due(request, headers, `/api/sale-invoices/${s.invA.id}`)).toBe(150);
  expect(await due(request, headers, `/api/sale-invoices/${s.invB.id}`)).toBe(40);

  // Bill payments list → open, change to 75.50, save; then void.
  await page.goto('/bill-payments');
  await page.getByRole('row', { name: /Quarry Road Paper/ }).click();
  await expect(page).toHaveURL(new RegExp(`/bill-payments/${s.billPayment}$`));
  await expect(page.getByLabel('Payment for bill P6-B-1')).toHaveValue('120.00');
  await page.getByLabel('Payment for bill P6-B-1').fill('75.50');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).not.toHaveURL(/\/bill-payments\/\d+$/);
  expect(await due(request, headers, `/api/bills/${s.bill}`)).toBe(124.5);

  await page.goto(`/bill-payments/${s.billPayment}`);
  await expect(page.getByLabel('Payment for bill P6-B-1')).toHaveValue('75.50');
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void payment' }).click();
  await expect(page.getByText('Voided', { exact: true })).toBeVisible();
  expect(await due(request, headers, `/api/bills/${s.bill}`)).toBe(200);
});
