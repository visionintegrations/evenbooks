import { expect, test } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/**
 * M7-3b billable expenses against a live engine: a billable line on a published expense becomes an unbilled
 * charge, the invoice "Add to invoice" drawer adds it with a 10 % markup, and the saved invoice totals cost × 1.1.
 * Invented names only.
 */
test.setTimeout(300_000); // the org build alone can take minutes on a busy stack

test('billable expense → Add to invoice with 10 % markup → invoice total is cost × 1.1', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const call = async (method: 'post' | 'put' | 'get', url: string, data?: object) => {
    const res = await request[method](url, { headers, ...(data ? { data } : {}) });
    expect(res.ok(), `${method.toUpperCase()} ${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };

  // Billable on, default markup 0 (the drawer edit below sets 10 %).
  const settings = await call('put', '/api/ob/billable/settings', {
    enabled: true,
    defaultMarkupPercent: 0,
    incomeAccountId: null,
    markupAccountId: null,
  });
  expect(settings.enabled).toBe(true);
  expect(settings.income_account_id).toBeTruthy();

  const raw = await call('get', '/api/accounts?structure=flat');
  const accounts: { id: number; slug: string }[] = raw.accounts;
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;
  const customer = await call('post', '/api/customers', {
    customer_type: 'business',
    display_name: 'Juniper Studio',
    currency_code: 'USD',
  });
  const customerId: number = customer.id ?? customer.data?.id;

  const cost = 200;
  await call('post', '/api/expenses', {
    paymentDate: todayIso(),
    paymentAccountId: bank.id,
    referenceNo: 'R-88',
    publish: true,
    categories: [
      {
        index: 1,
        expenseAccountId: office.id,
        amount: cost,
        description: 'Display materials',
        billable: true,
        billableCustomerId: customerId,
      },
    ],
  });
  const charges = await call('get', `/api/ob/billable-charges?customer_id=${customerId}&status=unbilled`);
  expect(charges.data).toHaveLength(1);

  // New invoice for the customer: pick the charge in the drawer at 10 %.
  await page.goto(`/invoices/new?customerId=${customerId}`);
  await expect(page.getByText(/1 billable expense is ready to invoice/)).toBeVisible();
  await page.getByRole('button', { name: 'Add to invoice' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add to invoice' });
  const table = drawer.getByRole('table', { name: 'Billable expenses' });
  const row = table.getByRole('row').filter({ hasText: 'Display materials' });
  await expect(row).toContainText('$200.00');
  const markup = row.getByRole('textbox', { name: /^Markup %/ });
  await markup.fill('10');
  await expect(row).toContainText('$220.00');
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('table', { name: 'Added billable expenses' })).toContainText('$220.00');
  await expect(page.getByTestId('invoice-total-with-extras')).toHaveText('$220.00');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceId = page.url().split('/').pop()!;
  const inv = await call('get', `/api/sale-invoices/${invoiceId}`);
  expect((inv.data ?? inv).total).toBeCloseTo(cost * 1.1, 2);

  const billed = await call('get', `/api/ob/billable-charges/${charges.data[0].id}`);
  expect(billed.status).toBe('billed');
  expect(String(billed.invoice_id)).toBe(invoiceId);
});

test('billable trip (M7-3d-c) → Add to invoice at the mileage rate, no markup → the trip shows Billed', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const call = async (method: 'post' | 'put' | 'get', url: string, data?: object) => {
    const res = await request[method](url, { headers, ...(data ? { data } : {}) });
    expect(res.ok(), `${method.toUpperCase()} ${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  // A 10 % default markup must not apply to a trip: it bills at the rate per mile.
  await call('put', '/api/ob/billable/settings', { enabled: true, defaultMarkupPercent: 10 });
  await call('put', '/api/ob/mileage-settings', { billableRatePerMile: '0.8000' });
  const vehicle = await call('post', '/api/ob/vehicles', { name: 'Courier hatchback' });
  const customer = await call('post', '/api/customers', {
    customer_type: 'business',
    display_name: 'Marigold Events',
    currency_code: 'USD',
  });
  const customerId: number = customer.id ?? customer.data?.id;
  const trip = await call('post', '/api/ob/trips', {
    tripDate: todayIso(),
    vehicleId: vehicle.id,
    miles: '120',
    purposeType: 'business',
    purpose: 'Stage set-up',
    customerId,
    billable: true,
  });
  expect(trip.billing_status).toBe('unbilled');

  await page.goto(`/invoices/new?customerId=${customerId}`);
  await page.getByRole('button', { name: 'Add to invoice' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add to invoice' });
  const row = drawer
    .getByRole('table', { name: 'Billable expenses' })
    .getByRole('row')
    .filter({ hasText: 'Stage set-up' });
  await expect(row).toContainText('Mileage');
  await expect(row).toContainText('None');
  await expect(row.getByRole('textbox')).toHaveCount(0);
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('invoice-total-with-extras')).toHaveText('$96.00');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/\d+$/);
  const invoiceId = page.url().split('/').pop()!;
  const inv = await call('get', `/api/sale-invoices/${invoiceId}`);
  expect((inv.data ?? inv).total).toBeCloseTo(96, 2);

  await page.goto('/mileage');
  const tripRow = page.getByRole('table', { name: 'Trips' }).getByRole('row', { name: /Stage set-up/ });
  await expect(tripRow).toContainText('Billed');
  await expect(tripRow.getByRole('button', { name: /Delete trip/ })).toHaveCount(0);
});
