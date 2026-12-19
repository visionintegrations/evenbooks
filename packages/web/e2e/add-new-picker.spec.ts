import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/** "+ Add new" in a picker: type a name, choose it, and the new customer or vendor is created and selected. Invented names. */
test('add new: a customer from the invoice form and a vendor from the bill form', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const names = async (path: string) => {
    const res = await request.get(`${path}?page_size=50`, { headers });
    return ((await res.json()).data as { display_name: string }[]).map((c) => c.display_name);
  };

  await page.goto('/invoices/new');
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.fill('Harbor Light Bakery');
  await page.getByRole('option', { name: /Add new: Harbor Light Bakery/ }).click();
  await expect(page.getByText('Customer “Harbor Light Bakery” added.')).toBeVisible();
  await expect(customer).toHaveValue('Harbor Light Bakery');
  await expect.poll(() => names('/api/customers')).toContain('Harbor Light Bakery');

  await page.goto('/bills/new');
  const vendor = page.getByRole('combobox', { name: 'Vendor' });
  await vendor.fill('Granite Peak Paper');
  await page.getByRole('option', { name: /Add new: Granite Peak Paper/ }).click();
  await expect(vendor).toHaveValue('Granite Peak Paper');
  await expect.poll(() => names('/api/vendors')).toContain('Granite Peak Paper');
});
