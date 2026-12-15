import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * P4d vendor credits against the engine (design/p4-credits-paid-at-sale.md, PR4): a vendor credit entered on its
 * form is offered as "Credit applied" in Pay bills and settles a bill together with the payment in one save; a
 * second credit gets a refund and is applied to a bill from its own form; its void is refused while it is used,
 * and goes through once the bill application is removed and the refund voided. Invented names only.
 */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label, exact: true });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

test('vendor credit: credit applied in Pay bills, refund, apply, void after removing', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const ok = async (res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) => {
    expect(res.ok(), `${what}: ${await res.text()}`).toBe(true);
    const body = await res.json();
    return body.data ?? body;
  };
  const flat = (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
    id: number;
    slug: string;
    name: string;
  }[];
  const office = flat.find((a) => a.slug === 'office-expenses')!;
  const bank = flat.find((a) => a.slug === 'bank-account')!;
  const vendor = await ok(
    await request.post('/api/vendors', { headers, data: { display_name: 'Saltmarsh Paper Co' } }),
    'vendor',
  );
  const bill = async (no: string, date: string, rate: number) =>
    ok(
      await request.post('/api/bills', {
        headers,
        data: {
          vendor_id: vendor.id,
          bill_date: date,
          due_date: date,
          bill_number: no,
          open: true,
          entries: [{ index: 1, cost_account_id: office.id, description: 'Paper', quantity: 1, rate }],
        },
      }),
      `bill ${no}`,
    );
  const billA = await bill('SP-1', '2026-11-01', 100);
  const billB = await bill('SP-2', '2026-11-15', 60);
  const dueOf = async (id: number) =>
    Number((await ok(await request.get(`/api/bills/${id}`, { headers }), 'bill')).due_amount);
  const credits = async () =>
    (await ok(
      await request.get('/api/vendor-credits?page_size=50&column_sort_by=credit_date', { headers }),
      'credits',
    )) as { id: number; reference_no: string | null; credits_remaining: number }[];

  // 1. Enter a vendor credit of 40.00 on its form (from the vendor's row action URL).
  await page.goto(`/vendor-credits/new?vendorId=${vendor.id}`);
  await expect(page.locator('#vc-address')).toHaveValue(/Saltmarsh Paper Co/);
  await pick(page, 'Category, line 1', office.name);
  await page.getByLabel('Amount, line 1').fill('40');
  await page.getByLabel('Ref no.').fill('VC-40');
  await expect(page.getByText('Credit amount')).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/Vendor credit .*\$40\.00 saved/)).toBeVisible();
  await expect
    .poll(async () => (await credits()).find((c) => c.reference_no === 'VC-40')?.credits_remaining)
    .toBe(40);

  // 2. Pay bills: ticking SP-1 uses the credit first; the payment is the rest.
  await page.goto(`/pay-bills?billId=${billA.id}`);
  await expect(page.getByLabel('Credit applied to bill SP-1')).toHaveValue('40.00');
  await expect(page.getByLabel('Payment for bill SP-1')).toHaveValue('60.00');
  await page.getByLabel('Payment account').selectOption(String(bank.id));
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/\$40\.00 of vendor credit applied/)).toBeVisible();
  await expect.poll(() => dueOf(billA.id)).toBe(0);
  await expect
    .poll(async () => (await credits()).find((c) => c.reference_no === 'VC-40')?.credits_remaining)
    .toBe(0);
  await page.goto('/bills');
  await expect(page.getByRole('row', { name: /SP-1/ })).toContainText('Paid');

  // 3. A second credit (30.00): record a 10.00 refund, then apply the rest to SP-2 from its form.
  const second = await ok(
    await request.post('/api/vendor-credits', {
      headers,
      data: {
        vendor_id: vendor.id,
        vendor_credit_date: '2026-12-01',
        reference_no: 'VC-30',
        open: true,
        entries: [
          { index: 1, cost_account_id: office.id, description: 'Returned reams', quantity: 1, rate: 30 },
        ],
      },
    }),
    'second credit',
  );
  await page.goto(`/vendors/${vendor.id}`);
  await page.getByRole('row', { name: /VC-30/ }).click();
  await expect(page).toHaveURL(new RegExp(`/vendor-credits/${second.id}$`));
  await expect(page.getByText('Credit left')).toContainText('$30.00');
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Record a refund' }).click();
  await page.getByLabel('Deposit to').selectOption(String(bank.id));
  await page.getByLabel('Amount', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Record refund' }).click();
  await expect(page.getByText('Refund recorded.')).toBeVisible();
  await expect(page.getByText('Credit left')).toContainText('$20.00');

  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Apply to bills' }).click();
  await expect(page.getByLabel('Credit for bill SP-2')).toHaveValue('20.00');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Vendor credit applied.')).toBeVisible();
  await expect.poll(() => dueOf(billB.id)).toBe(40);

  // 4. Void is refused while the credit is used; remove the application and void the refund, then void it.
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByRole('button', { name: 'Void vendor credit' }).click();
  await expect(page.getByRole('alert')).toContainText('Remove those first');
  await page.getByRole('button', { name: 'Show where it’s used' }).click();
  await page.getByRole('button', { name: 'Remove credit from bill SP-2' }).click();
  await expect(page.getByText('The credit is no longer applied to that bill.')).toBeVisible();
  await expect.poll(() => dueOf(billB.id)).toBe(60);
  await page.getByRole('button', { name: /^Void refund / }).click();
  await page.getByRole('button', { name: 'Void refund', exact: true }).click();
  await expect(page.getByText('The refund is voided.')).toBeVisible();

  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Void' }).click();
  await page.getByLabel('Reason (optional)').fill('Entered in error');
  await page.getByRole('button', { name: 'Void vendor credit' }).click();
  await expect(page.getByText('The vendor credit is voided.')).toBeVisible();
  await expect(page.getByText('Voided', { exact: true })).toBeVisible();
  const voids = await ok(
    await request.get(`/api/voids?document_type=VendorCredit&ids=${second.id}`, { headers }),
    'voids',
  );
  expect(voids).toHaveLength(1);
});
