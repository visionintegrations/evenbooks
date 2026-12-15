import { expect, test, type APIRequestContext } from '@playwright/test';
import { newCompany } from './session';

/** M8 P9b (G22) bad-debt write-off from the invoice form (design/m8-p9-small-items.md). Invented names only. */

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
  const badDebt = idOf(
    await json(
      await request.post('/api/accounts', { headers, data: { name: 'Bad debt', accountType: 'expense' } }),
      'bad debt account',
    ),
  );
  const item = idOf(
    await json(
      await request.post('/api/items', {
        headers,
        data: {
          name: 'Tree trimming visit',
          type: 'service',
          sellable: true,
          sell_price: 120,
          sell_account_id: income.id,
        },
      }),
      'item',
    ),
  );
  const customer = idOf(
    await json(
      await request.post('/api/customers', {
        headers,
        data: { customerType: 'business', displayName: 'Maple Lane Bakery', currencyCode: 'USD' },
      }),
      'customer',
    ),
  );
  const invoice = idOf(
    await json(
      await request.post('/api/sale-invoices', {
        headers,
        data: {
          customerId: customer,
          invoiceDate: today,
          dueDate: today,
          delivered: true,
          entries: [{ index: 1, itemId: item, rate: 120, quantity: 1 }],
        },
      }),
      'invoice',
    ),
  );
  return { invoice: String(invoice), badDebt: String(badDebt) };
}

const ledgerRows = async (request: APIRequestContext, headers: Headers, invoiceId: string) => {
  const res = await json(
    await request.get(
      `/api/reports/transactions-by-reference?referenceType=InvoiceWriteOff&referenceId=${invoiceId}`,
      { headers },
    ),
    'write-off rows',
  );
  return (res.transactions ?? []) as { debit: unknown; credit: unknown }[];
};

test('write off an open invoice from More, then cancel the write-off', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const { invoice, badDebt } = await seed(request, headers);

  await page.goto(`/invoices/${invoice}`);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Write off' }).click();
  const dialog = page.getByRole('dialog', { name: 'Write off invoice' });
  await expect(dialog.getByTestId('writeoff-amount')).toHaveText('$120.00');
  await expect(dialog.getByLabel('Expense account')).toHaveValue(badDebt);
  await dialog.getByLabel('Reason (optional)').fill('Business closed');
  await dialog.getByRole('button', { name: 'Write off' }).click();

  await expect(page.getByTestId('invoice-written-off')).toHaveText('Written off $120.00');
  await expect(dialog).toBeHidden();
  const rows = await ledgerRows(request, headers, invoice);
  expect(rows).toHaveLength(2);

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Cancel write-off' }).click();
  await expect(page.getByTestId('invoice-written-off')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Receive payment' })).toBeVisible();
  expect(await ledgerRows(request, headers, invoice)).toHaveLength(4);
});
