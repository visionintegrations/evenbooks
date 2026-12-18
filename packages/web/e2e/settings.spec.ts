import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
const section = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const saved = async (page: Page) => {
  // The previous save's toast may still be showing; check the newest one.
  await expect(page.getByText(/^Settings saved\.$/).last()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
};

test('settings: company, sales, expenses and advanced save to the engine', async ({ page, request }) => {
  const { headers } = await newCompany(request, page);
  const get = async (path: string) => (await request.get(path, { headers })).json();

  // Gear → Account and settings.
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Account and settings' }).click();
  await expect(page.getByRole('heading', { name: 'Account and settings' })).toBeVisible();

  // Company name; only one section edits at a time.
  await page.getByRole('button', { name: 'Edit Company name' }).click();
  await expect(page.getByRole('button', { name: 'Edit Address' })).toBeDisabled();
  await page.locator('#set-company-name').fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // The field shows the error; the form also announces it once in a screen-reader-only alert.
  await expect(page.locator('#set-company-name')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert').filter({ hasText: 'Enter your company name' })).toHaveCount(1);
  await page.locator('#set-company-name').fill('Maple Lane Studio');
  await page.locator('#set-tax-number').fill('12-3456789');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Company name')).toContainText('Maple Lane Studio');
  // The top bar shows the new name straight away, without a reload.
  await expect(page.getByTestId('company-name')).toHaveText('Maple Lane Studio');

  await page.getByRole('button', { name: 'Edit Address' }).click();
  await page.locator('#set-address1').fill('42 Orchard Way');
  await page.locator('#set-city').fill('Springfield');
  await page.locator('#set-stateProvince').fill('IL');
  await page.locator('#set-postalCode').fill('62704');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Address')).toContainText('Springfield, IL 62704');
  const org = (await get('/api/organization/current')).metadata;
  expect(org.name).toBe('Maple Lane Studio');
  expect(org.tax_number).toBe('12-3456789');
  expect(org.address).toMatchObject({
    address1: '42 Orchard Way',
    city: 'Springfield',
    postal_code: '62704',
  });

  // Sales: preferred invoice terms (A4) and the default invoice message.
  await page.getByRole('tab', { name: 'Sales' }).click();
  await expect(section(page, 'Sales form content')).toContainText('Not available yet');
  await page.getByRole('button', { name: 'Edit Preferred invoice terms' }).click();
  await page.locator('#set-terms').selectOption({ label: 'Net 30' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Preferred invoice terms')).toContainText('Net 30');
  const terms: { name: string; is_default: number | boolean }[] = await get('/api/ob/payment-terms');
  expect(terms.filter((t) => Boolean(t.is_default)).map((t) => t.name)).toEqual(['Net 30']);

  await page.getByRole('button', { name: 'Edit Messages' }).click();
  await page.locator('#set-inv-message').fill('Thank you for choosing us.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  let settings: { group: string; key: string; value: unknown }[] = await get('/api/settings');
  const setting = (group: string, key: string) =>
    settings.find((s) => s.group === group && s.key === key)?.value;
  expect(setting('sales_invoices', 'customer_notes')).toBe('Thank you for choosing us.');

  // G39: invoices, estimates, sales receipts and credit memos keep their own numbering and default message, and new forms
  // start from them.
  await page.getByRole('button', { name: 'Edit Messages' }).click();
  await page.locator('#set-est-message').fill('Prices hold for 30 days.');
  await page.locator('#set-rcpt-message').fill('Paid in full, thank you.');
  await page.locator('#set-cm-message').fill('Credit for returned goods.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await page.getByRole('button', { name: 'Edit Custom transaction numbers' }).click();
  await page.locator('#set-est-prefix').fill('Q-');
  await page.locator('#set-est-next').fill('0100');
  await page.getByRole('checkbox', { name: 'Custom credit memo numbers' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Custom transaction numbers')).toContainText('Off (next estimate no. Q-0100)');
  settings = await get('/api/settings');
  expect(setting('sales_estimates', 'customer_notes')).toBe('Prices hold for 30 days.');
  expect(setting('sales_estimates', 'number_prefix')).toBe('Q-');
  expect(setting('sales_estimates', 'next_number')).toBe('0100');
  expect(setting('sales_receipts', 'receipt_message')).toBe('Paid in full, thank you.');
  expect(setting('credit_note', 'customer_notes')).toBe('Credit for returned goods.');
  expect(String(setting('credit_note', 'auto_increment'))).toMatch(/^(false|0)$/);
  // The invoice number is exactly the engine's prefix + next number (the seeded company numbers invoices).
  expect(String(setting('sales_invoices', 'auto_increment'))).toMatch(/^(true|1)$/);
  const nextInvoiceNo = `${setting('sales_invoices', 'number_prefix') ?? ''}${setting('sales_invoices', 'next_number') ?? ''}`;
  expect(nextInvoiceNo).toMatch(/\d+$/);
  await page.goto('/invoices/new');
  await expect(page.locator('#invoiceNo')).toHaveValue(nextInvoiceNo);
  await expect(page.locator('#msgInvoice')).toHaveValue('Thank you for choosing us.');
  await page.goto('/estimates/new');
  await expect(page.locator('#estimateNo')).toHaveValue('Q-0100');
  await expect(page.locator('#msgEstimate')).toHaveValue('Prices hold for 30 days.');
  await page.goto('/sales-receipts/new');
  await expect(page.locator('#sf-number')).toHaveValue(/^REC-\d+$/);
  await expect(page.locator('#sf-message')).toHaveValue('Paid in full, thank you.');
  await page.goto('/credit-memos/new');
  await expect(page.locator('#sf-message')).toHaveValue('Credit for returned goods.');
  await expect(page.locator('#sf-number')).toHaveValue('');
  await page.goto('/settings?tab=sales');

  // Expenses: default payment account, then the Expense form preselects it.
  await page.getByRole('tab', { name: 'Expenses' }).click();
  await page.getByRole('button', { name: 'Edit Bills and expenses' }).click();
  await page.locator('#set-exp-account').selectOption({ label: 'Petty Cash' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Bills and expenses')).toContainText('Petty Cash');
  const accounts: { id: number; slug: string }[] = (await get('/api/accounts?structure=flat')).accounts;
  const petty = accounts.find((a) => a.slug === 'petty-cash')!;
  settings = await get('/api/settings');
  expect(Number(setting('expenses', 'preferred_payment_account'))).toBe(petty.id);
  await page.goto('/expenses/new');
  await expect(page.locator('#exp-account option:checked')).toHaveText('Petty Cash');

  // Advanced: accounting method; the fiscal year and Close the books rows (B4) sit below it; categories when A2 is installed.
  await page.goto('/settings?tab=advanced');
  await page.getByRole('button', { name: 'Edit Accounting' }).click();
  await page.locator('#set-basis').selectOption('cash');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Accounting')).toContainText('Cash');
  await page.getByRole('button', { name: 'Edit First month of fiscal year' }).click();
  await page.getByRole('combobox', { name: 'First month of fiscal year' }).selectOption('April');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('April', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Close the books' })).toBeVisible();
  expect((await get('/api/organization/current')).metadata.fiscal_year).toBe('april');
  settings = await get('/api/settings');
  expect(setting('organization', 'accounting_basis')).toBe('cash');

  const dims = await request.get('/api/ob/dimensions/settings', { headers });
  if (dims.ok()) {
    await page.getByRole('button', { name: 'Edit Categories' }).click();
    await page.getByRole('checkbox', { name: 'Track classes' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await saved(page);
    await expect(section(page, 'Categories')).toContainText('On (One to each row in transaction)');
    expect((await get('/api/ob/dimensions/settings')).track_classes).toBe(true);
  } else {
    await expect(section(page, 'Categories')).toContainText('Needs class and location tracking');
  }

  // Done leaves settings.
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'Account and settings' })).toHaveCount(0);
});

test('settings: Close warns about unsaved edits, discard returns to the page you came from', async ({
  page,
  request,
}) => {
  await newCompany(request, page);
  await page.goto('/customers');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Account and settings' }).click();
  await expect(page.getByRole('heading', { name: 'Account and settings' })).toBeVisible();

  // Switching tabs must not make Close step back through them.
  await page.getByRole('tab', { name: 'Sales' }).click();
  await page.getByRole('tab', { name: 'Company' }).click();

  await page.getByRole('button', { name: 'Edit Company name' }).click();
  await page.locator('#set-company-name').fill('Unsaved Name Co');
  const prompts: string[] = [];
  let accept = false;
  page.on('dialog', (d) => {
    prompts.push(d.message());
    return accept ? d.accept() : d.dismiss();
  });
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect.poll(() => prompts.length).toBe(1);
  expect(prompts[0]).toMatch(/unsaved changes/i);
  await expect(page.locator('#set-company-name')).toHaveValue('Unsaved Name Co');
  expect(new URL(page.url()).pathname).toBe('/settings');

  accept = true;
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\/customers$/);
});
