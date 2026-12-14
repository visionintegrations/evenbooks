import { expect, test, type Page } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/** M8 P2 money movement against the engine: bank deposit, transfer, pay down, card credit. Invented names only. */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label, exact: true });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('deposit a payment, transfer, pay down a card, and post then void a card credit', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const ok = async (res: Awaited<ReturnType<typeof request.post>>, what: string) => {
    expect(res.ok(), `${what}: ${await res.text()}`).toBe(true);
    const body = await res.json();
    return body.data ?? body;
  };
  for (const [name, account_type, code] of [
    ['Northside Checking', 'bank', '1901'],
    ['Northside Savings', 'bank', '1902'],
    ['Fleet Visa', 'credit-card', '2901'],
  ])
    await ok(await request.post('/api/accounts', { headers, data: { name, account_type, code } }), name);
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
  }[];
  const undepositedId = flat.find((a) => a.slug === 'undeposited-funds')!.id;
  const incomeId = flat.find((a) => a.slug === 'sales-of-service-income')!.id;

  // A customer pays an invoice into Undeposited Funds.
  const today = todayIso();
  const item = await ok(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Dock repair',
        type: 'service',
        sellable: true,
        sell_price: 1200,
        sell_account_id: incomeId,
      },
    }),
    'item',
  );
  const customer = await ok(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Pinecrest Marina', currency_code: 'USD' },
    }),
    'customer',
  );
  const invoice = await ok(
    await request.post('/api/sale-invoices', {
      headers,
      data: {
        customer_id: customer.id,
        invoice_date: today,
        due_date: today,
        delivered: true,
        entries: [{ index: 1, item_id: item.id, rate: 1200, quantity: 1 }],
      },
    }),
    'invoice',
  );
  await ok(
    await request.post('/api/payments-received', {
      headers,
      data: {
        customerId: customer.id,
        paymentDate: today,
        amount: 1200,
        referenceNo: 'CHK-881',
        depositAccountId: undepositedId,
        entries: [{ invoiceId: invoice.id, paymentAmount: 1200 }],
      },
    }),
    'payment',
  );

  // Bank deposit: tick the payment, deposit it into checking.
  await page.goto('/bank-deposits/new');
  const waiting = page.getByRole('table', { name: 'Payments waiting to be deposited' });
  await expect(waiting.getByRole('row', { name: /Pinecrest Marina/ })).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText('Choose the account the money goes into')).toBeVisible();
  await pick(page, 'Account', 'Northside Checking');
  await page.getByRole('checkbox', { name: /^Deposit payment from Pinecrest Marina/ }).click();
  await expect(page.getByTestId('bd-total')).toHaveText('$1,200.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/bank-deposits\/\d+$/);
  await expect(page.getByTestId('doc-amount')).toHaveText('$1,200.00');
  // It left Undeposited Funds.
  const items = await (await request.get('/api/ob/undeposited-funds/items', { headers })).json();
  expect(items).toEqual([]);
  await page.goto('/bank-deposits/new');
  await expect(page.getByText('Nothing is waiting to be deposited.')).toBeVisible();

  // Transfer checking → savings.
  await page.goto('/transfers/new');
  await pick(page, 'Transfer funds from', 'Northside Checking');
  await pick(page, 'Transfer funds to', 'Northside Savings');
  await page.locator('#tr-amount').fill('500');
  await page.locator('#tr-memo').fill('Move to savings');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/transfers\/\d+$/);
  await expect(page.getByTestId('doc-amount')).toHaveText('$500.00');
  await expect(page.getByText('Move to savings')).toBeVisible();

  // Pay down the card from checking (no payee field).
  await page.goto('/pay-down-credit-card/new');
  await expect(page.getByRole('combobox', { name: 'Payee' })).toHaveCount(0);
  await pick(page, 'Which credit card', 'Fleet Visa');
  await page.locator('#tr-amount').fill('300');
  await pick(page, 'Bank account paid from', 'Northside Checking');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/pay-down-credit-card\/\d+$/);
  await expect(page.getByTestId('doc-amount')).toHaveText('$300.00');

  // Card credit with two category lines, then void it.
  await ok(
    await request.post('/api/vendors', {
      headers,
      data: { display_name: 'Harbor Office Supply', currency_code: 'USD' },
    }),
    'vendor',
  );
  await page.goto('/credit-card-credits/new');
  await pick(page, 'Payee', 'Harbor Office Supply');
  await pick(page, 'Bank/Credit account', 'Fleet Visa');
  await pick(page, 'Category, line 1', 'Office expenses');
  await page.getByRole('textbox', { name: 'Amount, line 1' }).fill('50');
  await pick(page, 'Category, line 2', 'Office expenses');
  await page.getByRole('textbox', { name: 'Amount, line 2' }).fill('30');
  await expect(page.getByTestId('cc-total')).toHaveText('$80.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).toHaveURL(/\/credit-card-credits\/\d+$/);
  await expect(page.getByTestId('doc-amount')).toHaveText('$80.00');
  await page.getByRole('button', { name: 'Void', exact: true }).click();
  await page.getByRole('button', { name: 'Void credit card credit' }).click();
  await expect(page.getByText('Voided', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Void', exact: true })).toHaveCount(0);
});
