import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/** Invented names only. */
const pick = async (page: Page, label: string, text: string) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(text);
  await page
    .getByRole('option', { name: new RegExp(`^${text}`) })
    .first()
    .click();
};

interface Entry {
  account_id: number;
  debit: number | null;
  credit: number | null;
  note: string | null;
  contact_id: number | null;
}

test('journal entry: balanced grid, A/P name rule, edit and reverse', async ({ page, request }) => {
  // The shared stack builds a fresh company first, which can take minutes under load.
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const vendor = await (
    await request.post('/api/vendors', { headers, data: { display_name: 'Cedar Lane Hardware' } })
  ).json();
  const flat = async () =>
    (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
      id: number;
      name: string;
      slug: string;
      amount: number | null;
    }[];
  const before = await flat();
  const office = before.find((a) => a.slug === 'office-expenses')!;
  const bank = before.find((a) => a.slug === 'bank-account')!;
  const ap = before.find((a) => a.slug === 'accounts-payable')!;

  // "+ New" → Journal entry.
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('link', { name: 'Journal entry' }).click();
  await expect(page.getByRole('heading', { name: 'Journal Entry #1' })).toBeVisible();
  await expect(page.locator('#je-no')).toHaveValue('1');

  // Out of balance blocks the save.
  await pick(page, 'Account, line 1', 'Office expenses');
  await page.getByLabel('Debits, line 1').fill('250');
  await page.getByLabel('Description, line 1').fill('December cleaning');
  await pick(page, 'Account, line 2', 'Bank Account');
  // Choosing the account filled the balancing credit and copied the description down.
  await expect(page.getByLabel('Credits, line 2')).toHaveValue('250.00');
  await expect(page.getByLabel('Description, line 2')).toHaveValue('December cleaning');
  await page.getByLabel('Credits, line 2').fill('200');
  await expect(page.getByText('Out of balance by $50.00')).toBeVisible();
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/Debits and credits must be equal\. Out of balance by \$50\.00/)).toBeVisible();

  // A/P line without a Name is refused.
  await page.getByLabel('Credits, line 2').fill('150+50');
  await page.getByLabel('Credits, line 2').blur();
  await expect(page.getByLabel('Credits, line 2')).toHaveValue('200.00');
  await pick(page, 'Account, line 3', 'Accounts Payable');
  await expect(page.getByLabel('Credits, line 3')).toHaveValue('50.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/choose a vendor in the Name column for an Accounts Payable/)).toBeVisible();
  await pick(page, 'Name, line 3', 'Cedar Lane');
  await page.locator('#je-memo').fill('Year-end cleanup');
  await expect(page.getByTestId('total-debits')).toHaveText('$250.00');
  await expect(page.getByTestId('total-credits')).toHaveText('$250.00');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Journal entry #1 saved\.$/)).toBeVisible({ timeout: 20_000 });

  // The engine agrees.
  const list = (await (await request.get('/api/manual-journals?page_size=10', { headers })).json()).data;
  expect(list).toHaveLength(1);
  const id = list[0].id;
  const saved = await (await request.get(`/api/manual-journals/${id}`, { headers })).json();
  expect(saved.journal_number).toBe('1');
  expect(saved.amount).toBe(250);
  expect(saved.description).toBe('Year-end cleanup');
  const lines = (saved.entries as Entry[]).map((e) => [
    e.account_id,
    e.debit ?? 0,
    e.credit ?? 0,
    e.contact_id,
  ]);
  expect(lines).toEqual([
    [office.id, 250, 0, null],
    [bank.id, 0, 200, null],
    [ap.id, 0, 50, vendor.id],
  ]);
  const after = await flat();
  expect(after.find((a) => a.id === bank.id)!.amount).toBeCloseTo((bank.amount ?? 0) - 200, 3);
  expect(after.find((a) => a.id === ap.id)!.amount).toBeCloseTo((ap.amount ?? 0) + 50, 3);

  // Reopen from the recent list, edit, save.
  await page.goto('/journal-entries/new');
  await expect(page.locator('#je-no')).toHaveValue('2');
  await page.getByRole('button', { name: 'Recent journal entries' }).click();
  await page.getByRole('menuitem', { name: /#1/ }).click();
  await expect(page.getByRole('heading', { name: 'Journal Entry #1' })).toBeVisible();
  await expect(page.getByLabel('Debits, line 1')).toHaveValue('250.00');
  await page.getByLabel('Debits, line 1').fill('300');
  await page.getByLabel('Credits, line 2').fill('250');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Journal entry #1 saved\.$/)).toBeVisible({ timeout: 20_000 });
  const edited = await (await request.get(`/api/manual-journals/${id}`, { headers })).json();
  expect(edited.amount).toBe(300);

  // Reverse: swapped lines dated the first of next month.
  await page.goto(`/journal-entries/${id}`);
  await page.getByRole('button', { name: 'Reverse' }).click();
  await expect(page.getByRole('heading', { name: 'Journal Entry #2' })).toBeVisible();
  await expect(page.locator('#je-memo')).toHaveValue('Reverse of journal entry #1');
  await expect(page.getByLabel('Credits, line 1')).toHaveValue('300.00');
  await expect(page.getByLabel('Debits, line 2')).toHaveValue('250.00');
  const date = await page.locator('#je-date').inputValue();
  expect(date).toMatch(/^\d{4}-\d{2}-01$/);
  await page.getByRole('button', { name: 'Save and close' }).click();
  await expect(page.getByText(/^Journal entry #2 saved\.$/)).toBeVisible({ timeout: 20_000 });

  const all = (await (await request.get('/api/manual-journals?page_size=10', { headers })).json()).data;
  const rev = all.find((j: { journal_number: string }) => j.journal_number === '2');
  const revFull = await (await request.get(`/api/manual-journals/${rev.id}`, { headers })).json();
  expect(revFull.date).toBe(date);
  expect(
    (revFull.entries as Entry[]).map((e) => [e.account_id, e.debit ?? 0, e.credit ?? 0, e.contact_id]),
  ).toEqual([
    [office.id, 0, 300, null],
    [bank.id, 250, 0, null],
    [ap.id, 50, 0, vendor.id],
  ]);
});
