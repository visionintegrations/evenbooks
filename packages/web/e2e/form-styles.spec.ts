import { expect, test, type APIRequestContext } from '@playwright/test';
import { todayIso } from '../src/lib/dates';
import { newCompany } from './session';

/** M8 P8 (G18) custom form styles against the engine. Invented names only. */
const json = async (res: Awaited<ReturnType<APIRequestContext['get']>>, what: string) => {
  expect(res.ok(), `${what}: ${res.status()} ${await res.text()}`).toBe(true);
  const body = await res.json();
  return body.data ?? body;
};

// 1×1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('custom form styles: new invoice style, live preview, make default, invoice PDF', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const storage = await json(await request.get('/api/ob/attachments/status', { headers }), 'storage status');
  const configured = Boolean(storage.configured);
  test.info().annotations.push({
    type: 'storage',
    description: configured ? 'configured' : 'not configured: logo step skipped',
  });

  await page.goto('/settings/forms');
  const table = page.getByRole('table', { name: 'Form styles' });
  await expect(table.getByRole('row')).toHaveCount(6); // header + one Standard style per form type
  await page.getByRole('button', { name: 'New style' }).click();
  await page.getByRole('menuitem', { name: 'Invoice' }).click();
  await expect(page).toHaveURL(/\/settings\/forms\/new\?type=SaleInvoice/);

  const frame = page.getByTitle('Form preview');
  await expect(frame).toHaveAttribute('sandbox', '');
  await expect(frame).toHaveAttribute('srcdoc', /Date due/, { timeout: 30_000 });

  await page.getByLabel('Style name').fill('Harbor invoice');
  if (configured) {
    await page
      .getByLabel('Upload logo')
      .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByText('The preview shows the new logo once the style is saved.')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Main colour #2f6f4e' }).click();
  await page.getByRole('tab', { name: 'Content' }).click();
  await page.getByLabel('Print Due date').click();
  await page.getByLabel('Label for Invoice number').fill('Bill no.');
  await expect(frame).toHaveAttribute('srcdoc', /Bill no\./, { timeout: 30_000 });
  await expect(frame).not.toHaveAttribute('srcdoc', /Date due/);
  await page.getByRole('button', { name: 'Save and make default' }).click();

  await expect(page).toHaveURL(/\/settings\/forms$/);
  const row = table.getByRole('row', { name: /Harbor invoice/ });
  await expect(row).toContainText('Default');
  // The engine seeds each form type's predefined style as "Standard Template".
  const standard = table.getByRole('row').filter({ hasText: /^Standard Template\s*Invoice/ });
  await expect(standard).toHaveCount(1);
  await expect(standard).not.toContainText('Default');

  const styles = (await json(
    await request.get('/api/pdf-templates?resource=SaleInvoice', { headers }),
    'styles',
  )) as { id: number; template_name: string; default: boolean | number }[];
  const mine = styles.find((s) => s.template_name === 'Harbor invoice')!;
  expect(Boolean(mine.default)).toBe(true);
  const detail = await json(await request.get(`/api/pdf-templates/${mine.id}`, { headers }), 'style');
  expect(detail.attributes).toMatchObject({
    primary_color: '#2f6f4e',
    show_due_date: false,
    invoice_number_label: 'Bill no.',
  });
  if (configured) expect(detail.attributes.company_logo_key).toBeTruthy();

  // The invoice footer's Customize opens this default style.
  await page.goto('/invoices/new');
  await page.getByRole('button', { name: 'Customize' }).click();
  await expect(page.getByLabel('Style name')).toHaveValue('Harbor invoice');

  // The invoice PDF renders with the default style (skipped without the PDF service, as in P3).
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
  }[];
  const item = await json(
    await request.post('/api/items', {
      headers,
      data: {
        name: 'Harbor survey',
        type: 'service',
        sellable: true,
        sell_price: 300,
        sell_account_id: flat.find((a) => a.slug === 'sales-of-service-income')!.id,
      },
    }),
    'item',
  );
  const customer = await json(
    await request.post('/api/customers', {
      headers,
      data: { customer_type: 'business', display_name: 'Bayside Moorings', currency_code: 'USD' },
    }),
    'customer',
  );
  const invoice = await json(
    await request.post('/api/sale-invoices', {
      headers,
      data: {
        customer_id: customer.id,
        invoice_date: todayIso(),
        due_date: todayIso(),
        delivered: true,
        entries: [{ index: 1, item_id: item.id, rate: 300, quantity: 1 }],
      },
    }),
    'invoice',
  );
  const pdf = await request.get(`/api/sale-invoices/${invoice.id}`, {
    headers: { ...headers, accept: 'application/pdf' },
  });
  if (pdf.ok() && (pdf.headers()['content-type'] ?? '').includes('application/pdf')) {
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
  } else {
    if (process.env.E2E_REQUIRE_PDF === '1') throw new Error('PDF service unavailable (E2E_REQUIRE_PDF=1)');
    test.info().annotations.push({ type: 'skip', description: `PDF service unavailable (${pdf.status()})` });
  }
});
