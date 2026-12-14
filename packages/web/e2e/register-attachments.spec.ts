import { expect, test, type APIRequestContext } from '@playwright/test';
import { newCompany } from './session';

/** M8 P7 register and attachments (design/m8-p7-register-attachments.md). Invented names only. */

type Headers = Record<string, string>;

const json = async (res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return res.json();
};
const idOf = (r: { id?: number; data?: { id?: number } }) => r.id ?? r.data?.id;

async function seed(request: APIRequestContext, headers: Headers) {
  const today = new Date().toISOString().slice(0, 10);
  const raw = await json(await request.get('/api/accounts', { headers }), 'accounts');
  const accounts: { id: number; name: string; slug: string; account_type: string }[] = Array.isArray(raw)
    ? raw
    : (raw.accounts ?? raw.data);
  const bank = accounts.find((a) => a.account_type === 'bank')!;
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const expense = async (referenceNo: string, amount: number) =>
    String(
      idOf(
        await json(
          await request.post('/api/expenses', {
            headers,
            data: {
              paymentDate: today,
              paymentAccountId: bank.id,
              referenceNo,
              publish: true,
              categories: [{ index: 1, expenseAccountId: office.id, amount, description: 'Shop supplies' }],
            },
          }),
          `expense ${referenceNo}`,
        ),
      ),
    );
  const exp1 = await expense('P7-EXP-1', 125);
  const exp2 = await expense('P7-EXP-2', 40);
  const customer = String(
    idOf(
      await json(
        await request.post('/api/customers', {
          headers,
          data: { customerType: 'business', displayName: 'Bramble Lane Bakery', currencyCode: 'USD' },
        }),
        'customer',
      ),
    ),
  );
  return { bank, exp1, exp2, customer };
}

const expenseFiles = async (request: APIRequestContext, headers: Headers, id: string) => {
  const r = await json(await request.get(`/api/expenses/${id}`, { headers }), 'expense get');
  return ((r.attachments ?? r.data?.attachments ?? []) as unknown[]).length;
};

test('register from the chart of accounts; attach, download and remove files', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const s = await seed(request, headers);

  // Chart of accounts → View register for the bank: both expenses, running balance, ending balance.
  await page.goto('/chart-of-accounts');
  await page.getByRole('link', { name: `View register for ${s.bank.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/register/${s.bank.id}$`));
  await expect(page.getByRole('heading', { level: 1, name: s.bank.name })).toBeVisible();
  const register = page.getByRole('table', { name: 'Register' });
  // Expense lines carry no ref no. or payee in the report, so rows are told apart by amount.
  const lines = register.getByTestId('register-row');
  const row1 = lines.filter({ hasText: '125.00' });
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toContainText('125.00');
  await expect(lines.nth(1)).toContainText('40.00');
  await expect(lines.nth(1)).toContainText('165.00'); // running balance after both payments
  await expect(page.getByTestId('register-ending-balance')).toContainText('165.00');

  // Newest first reverses the order; each line keeps its running balance.
  await page.getByLabel('Newest first').check();
  await expect(lines.nth(0)).toContainText('165.00');
  await expect(lines.nth(1)).toContainText('125.00');
  await page.getByLabel('Newest first').uncheck();

  // A line opens its expense.
  await row1.getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`/expenses/${s.exp1}$`));

  const status = await json(
    await request.get('/api/ob/attachments/status', { headers }),
    'attachments status',
  );
  const configured = Boolean(status.configured ?? status.data?.configured);
  test.info().annotations.push({
    type: 'storage',
    description: configured ? 'configured' : 'not configured: attachment steps skipped',
  });
  if (!configured) {
    await expect(page.getByText(/File storage is not set up/)).toBeVisible();
    return;
  }

  // Attach a receipt on the expense form and save.
  const receipt = {
    name: 'p7-receipt.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('P7 receipt 125.00\n'),
  };
  await page.getByLabel('Add attachment').setInputFiles(receipt);
  const attached = page.getByRole('list', { name: 'Attached files' });
  await expect(attached.getByRole('button', { name: 'p7-receipt.txt', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).not.toHaveURL(new RegExp(`/expenses/${s.exp1}$`));
  expect(await expenseFiles(request, headers, s.exp1)).toBe(1);

  // Gear > Attachments lists it with its record; download gives the original name and bytes.
  await page.goto('/attachments');
  const files = page.getByRole('table', { name: 'Attachments' });
  const fileRow = files.getByRole('row').filter({ hasText: 'p7-receipt.txt' });
  await expect(fileRow.getByRole('link', { name: /^Expense/ })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    fileRow.getByRole('button', { name: 'Download p7-receipt.txt' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('p7-receipt.txt');
  const path = await download.path();
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(path!, 'utf8')).toBe('P7 receipt 125.00\n');

  // Remove it from the expense: the expense has no files, the file stays unattached on the list.
  await page.goto(`/expenses/${s.exp1}`);
  await page.getByRole('button', { name: 'Remove p7-receipt.txt' }).click();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page).not.toHaveURL(new RegExp(`/expenses/${s.exp1}$`));
  expect(await expenseFiles(request, headers, s.exp1)).toBe(0);
  await page.goto('/attachments');
  await expect(fileRow).toContainText('Not attached');

  // Attach a file to a customer from its Attachments tab.
  await page.goto(`/customers/${s.customer}`);
  await page.getByRole('tab', { name: 'Attachments' }).click();
  await page.getByLabel('Add attachment').setInputFiles({
    name: 'p7-contract.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('P7 contract\n'),
  });
  await expect(
    page
      .getByRole('list', { name: 'Attached files' })
      .getByRole('button', { name: 'p7-contract.txt', exact: true }),
  ).toBeVisible();
  await page.goto('/attachments');
  await expect(
    files
      .getByRole('row')
      .filter({ hasText: 'p7-contract.txt' })
      .getByRole('link', { name: /^Customer Bramble Lane Bakery/ }),
  ).toBeVisible();

  // Delete the unattached receipt from the list.
  page.once('dialog', (d) => void d.accept());
  await fileRow.getByRole('button', { name: 'Delete p7-receipt.txt' }).click();
  await expect(fileRow).toHaveCount(0);
});
