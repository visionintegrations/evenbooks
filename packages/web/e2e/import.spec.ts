import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/** M1 QuickBooks Online import (design m1-import-web.md). Fixtures use invented names. */
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/evenbooks/fixtures/qbo');
const STEPS = [
  { resource: 'accounts', title: 'Chart of accounts', file: 'accounts.csv' },
  { resource: 'customers', title: 'Customers', file: 'customers.csv' },
  { resource: 'vendors', title: 'Vendors', file: 'vendors.csv' },
  { resource: 'items', title: 'Products and services', file: 'items.csv' },
  { resource: 'invoices', title: 'Open invoices', file: 'open_invoices.csv' },
  { resource: 'bills', title: 'Unpaid bills', file: 'unpaid_bills.csv' },
] as const;

const tile = (page: Page, label: string) =>
  page.locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('+ dd');

async function upload(page: Page, title: string, file: { name: string; buffer: Buffer }, date?: string) {
  await page
    .getByLabel(`${title} file`)
    .setInputFiles({ name: file.name, mimeType: 'text/csv', buffer: file.buffer });
  if (date) await page.getByLabel(/^Conversion date/).fill(date);
  await page.getByRole('button', { name: 'Check file' }).click();
}

const fixture = (name: string) => ({ name, buffer: readFileSync(join(FIXTURES, name)) });

test('import: hub, six data types in order, re-import, row errors and skip, A/R and A/P', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);

  // Gear > Import data opens the hub: the six data steps plus Opening balances, which links to its own page,
  // then a separate Transactions list. `exact` keeps "Import steps" from also matching "Transaction import steps".
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Import data' }).click();
  await expect(page).toHaveURL(/\/migration$/);
  await expect(page.getByRole('heading', { name: 'Import data' })).toBeVisible();
  const importSteps = page.getByRole('list', { name: 'Import steps', exact: true });
  await expect(importSteps.getByRole('group')).toHaveCount(STEPS.length + 1);
  await expect(
    page.getByRole('list', { name: 'Transaction import steps', exact: true }).getByRole('group'),
  ).toHaveCount(8);
  await expect(
    page.getByRole('list', { name: 'More list import steps', exact: true }).getByRole('group'),
  ).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Open Opening balances' })).toHaveAttribute(
    'href',
    '/migration/opening-balances',
  );

  for (const step of STEPS) {
    await page.goto('/migration');
    await page.getByRole('link', { name: `Start ${step.title}` }).click();
    await expect(page).toHaveURL(new RegExp(`/migration/${step.resource}$`));
    const openItems = step.resource === 'invoices' || step.resource === 'bills';
    await upload(page, step.title, fixture(step.file), openItems ? '2025-12-31' : undefined);
    await expect(page.getByRole('table', { name: 'Column matching' })).toBeVisible();
    await expect(tile(page, 'With errors')).toHaveText('0');
    const ready = Number(await tile(page, 'Ready to import').textContent());
    expect(ready, `${step.resource} rows ready`).toBeGreaterThan(0);
    await expect(tile(page, 'Rows found')).toHaveText(String(ready));
    await page.getByRole('button', { name: `Import ${ready} ${ready === 1 ? 'row' : 'rows'}` }).click();
    await expect(page.getByLabel('Import results')).toBeVisible({ timeout: 60_000 });
    await expect(tile(page, 'Failed')).toHaveText('0');
    const saved =
      Number(await tile(page, 'Created').textContent()) +
      Number(await tile(page, 'Updated').textContent()) +
      Number(await tile(page, 'Linked').textContent());
    expect(saved, `${step.resource} rows saved`).toBe(ready);
  }

  // The hub remembers what was imported in this browser session.
  await page.goto('/migration');
  await expect(page.getByTestId('import-status-2')).toHaveText(/^Imported \d+$/);

  // Re-importing the same customers file adds nothing.
  await page.goto('/migration/customers');
  await upload(page, 'Customers', fixture('customers.csv'));
  await expect(tile(page, 'New')).toHaveText('0');
  await page.getByRole('button', { name: /^Import \d+ rows?$/ }).click();
  await expect(tile(page, 'Created')).toHaveText('0');

  // A broken copy: the bad row is flagged, import is blocked until it is skipped, then the rest imports.
  const original = readFileSync(join(FIXTURES, 'customers.csv'), 'utf8');
  const broken = original.replace('ap@harborlight.example', 'not an email');
  expect(broken).not.toBe(original);
  await page.getByRole('button', { name: 'Import again' }).click();
  await upload(page, 'Customers', { name: 'customers-broken.csv', buffer: Buffer.from(broken, 'utf8') });
  await expect(tile(page, 'With errors')).toHaveText('1');
  await expect(page.getByText("Email: Email isn't valid")).toBeVisible();
  const importButton = page.getByRole('button', { name: /^Import \d+ rows?$/ });
  await expect(importButton).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Skip rows with errors' }).click();
  await expect(importButton).toBeEnabled();
  await importButton.click();
  await expect(tile(page, 'Skipped')).toHaveText('1');
  await expect(tile(page, 'Failed')).toHaveText('0');

  // A/R equals the open invoices total and A/P the unpaid bills total (fixtures: 1,500.00 and 450.00).
  const aging = async (kind: 'receivable' | 'payable') => {
    const res = await request.get(`/api/reports/${kind}-aging-summary?asDate=2026-12-31`, {
      headers: { ...headers, accept: 'application/json' },
    });
    expect(res.ok()).toBe(true);
    return Number((await res.json()).data.total.total.amount);
  };
  expect(await aging('receivable')).toBe(1500);
  expect(await aging('payable')).toBe(450);
});

test('import: a .csv that is really another format is refused as unreadable', async ({ page, request }) => {
  // Needs the bounded CSV reader (server fix (a) in this change); the :dev engine image may predate it.
  test.skip(
    !process.env.E2E_ENGINE_HAS_BOUNDED_CSV,
    'set E2E_ENGINE_HAS_BOUNDED_CSV=1 on an engine with the fix',
  );
  await newCompany(request, page);
  await page.goto('/migration/accounts');
  await upload(page, 'Chart of accounts', {
    name: 'accounts.csv',
    buffer: Buffer.from('ID;PWXL;N;E\nC;Y1;X1;K"Account"\nE\n', 'utf8'),
  });
  await expect(page.getByText(/We couldn't read this file/)).toBeVisible();
});

/** G38 slice 4 (design m8-g38-import.md, "Slice 4"): a foreign-currency payment file, previewed and imported. */
test('import: foreign-currency payments show currency, rate and home total; a wrong currency is refused', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const get = async (path: string) => (await request.get(path, { headers })).json();
  const one = (r: { data?: unknown } & Record<string, unknown>) => (r.data ?? r) as Record<string, unknown>;

  await post('/api/ob/fx/settings/enable', {});
  const currencies = (await get('/api/currencies')) as
    { currency_code: string }[] | { data: { currency_code: string }[] };
  const codes = (Array.isArray(currencies) ? currencies : currencies.data).map((c) => c.currency_code);
  if (!codes.includes('EUR'))
    await post('/api/currencies', { currency_code: 'EUR', currency_name: 'Euro', currency_sign: '€' });
  await post('/api/ob/fx/rates', { currency_code: 'EUR', date: '2030-01-01', rate: '1.1' });
  const raw = await get('/api/accounts?structure=flat');
  const accounts: { id: number; slug: string; name: string }[] = raw.accounts;
  const income = accounts.find((a) => a.slug === 'sales-of-service-income')!;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;
  const item = one(
    await post('/api/items', {
      name: 'Canal tours',
      type: 'service',
      sellable: true,
      sell_price: 100,
      sell_account_id: income.id,
    }),
  );
  const customer = one(
    await post('/api/customers', {
      customer_type: 'business',
      display_name: 'Grachten Reisen',
      currency_code: 'EUR',
    }),
  );
  await post('/api/sale-invoices', {
    customer_id: customer.id,
    invoice_date: '2030-01-10',
    due_date: '2030-01-10',
    invoice_no: 'S4-INV-1',
    delivered: true,
    exchange_rate: 1.1,
    entries: [{ index: 1, item_id: item.id, quantity: 1, rate: 100 }],
  });

  const file = [
    'Payment no,Date,Customer,Deposit to,Invoice no,Amount,Currency,Exchange rate',
    `S4-PAY-1,2030-01-20,Grachten Reisen,${bank.name},S4-INV-1,100.00,EUR,1.20`,
    `S4-PAY-2,2030-01-21,Grachten Reisen,${bank.name},,5.00,GBP,`,
  ].join('\n');
  await page.goto('/migration/payments-received');
  await upload(page, 'Payments received', { name: 'payments-fx.csv', buffer: Buffer.from(file, 'utf8') });
  await expect(tile(page, 'With errors')).toHaveText('1');
  const preview = page.getByRole('table').filter({ hasText: 'Home total' });
  await expect(preview.getByRole('columnheader', { name: 'Exchange rate' })).toBeVisible();
  const first = preview.getByRole('row').filter({ hasText: 'S4-PAY-1' });
  await expect(first).toContainText('EUR');
  await expect(first).toContainText('From file');
  await expect(first).toContainText('120.00');
  await expect(page.getByText("GBP doesn't match; use EUR")).toBeVisible();

  await page.getByRole('checkbox', { name: 'Skip rows with errors' }).click();
  await page.getByRole('button', { name: /^Import 1 row$/ }).click();
  await expect(page.getByLabel('Import results')).toBeVisible({ timeout: 60_000 });
  await expect(tile(page, 'Created')).toHaveText('1');
  await expect(tile(page, 'Failed')).toHaveText('0');

  const invoices = (await get('/api/sale-invoices?search_keyword=S4-INV-1')) as {
    sales_invoices?: { invoice_no: string; due_amount: number }[];
    data?: { invoice_no: string; due_amount: number }[];
  };
  const list = invoices.sales_invoices ?? invoices.data ?? [];
  expect(Number(list.find((i) => i.invoice_no === 'S4-INV-1')?.due_amount)).toBe(0);
});
