import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/** M2 opening-balance wizard against a live engine. Invented names only. */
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
}

test('opening balances: enter, review, post, force over an earlier entry, re-post edits the same journal', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { headers } = await newCompany(request, page);
  const account = async (name: string, account_type: string, code: string) => {
    const res = await request.post('/api/accounts', { headers, data: { name, account_type, code } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await account('Northside Checking', 'bank', '1901');
  await account('Northside Savings', 'bank', '1902');
  await account('Fleet Visa', 'credit-card', '2901');
  await account('Truck Loan', 'long-term-liability', '2902');
  const flat = async () =>
    (await (await request.get('/api/accounts?structure=flat', { headers })).json()).accounts as {
      id: number;
      name: string;
      slug: string;
    }[];
  const accounts = await flat();
  const id = (name: string) => accounts.find((a) => a.name === name)!.id;
  const obe = accounts.find((a) => a.slug === 'opening-balance-equity')!;

  // Step 1: date.
  await page.goto('/migration/opening-balances');
  await expect(page.getByRole('heading', { name: 'Opening balances' })).toBeVisible();
  await page.getByLabel('Opening balances as of').fill('2025-12-31');
  await page.getByRole('button', { name: 'Next' }).click();

  // Step 2: the m1 worked example.
  await pick(page, 'Account, line 1', 'Northside Checking');
  await page.getByLabel('Debits, line 1').fill('10,000.00');
  await pick(page, 'Account, line 2', 'Northside Savings');
  await page.getByLabel('Debits, line 2').fill('2,500.00');
  await pick(page, 'Account, line 3', 'Fleet Visa');
  await page.getByLabel('Credits, line 3').fill('800.00');
  await pick(page, 'Account, line 4', 'Truck Loan');
  await page.getByLabel('Credits, line 4').fill('5,000.00');
  await expect(page.getByTestId('ob-difference')).toHaveText(
    'Opening Balance Equity will be credited $6,700.00.',
  );
  await page.getByRole('button', { name: 'Next' }).click();

  // Step 3: the engine's review.
  await expect(page.getByTestId('ob-review-obe')).toHaveText('$6,700.00 credit');
  await expect(page.getByTestId('ob-review-debits')).toHaveText('$12,500.00');
  await page.getByRole('button', { name: 'Post opening balances' }).click();
  await expect(page.getByText('Opening balances posted')).toBeVisible();
  const link = page.getByRole('link', { name: 'View journal entry' });
  const journalId = (await link.getAttribute('href'))!.split('/').pop()!;

  const journal = async (jid: string) =>
    (await (await request.get(`/api/manual-journals/${jid}`, { headers })).json()) as {
      date: string;
      entries: Entry[];
    };
  const posted = await journal(journalId);
  expect(posted.date.slice(0, 10)).toBe('2025-12-31');
  const net = (e: Entry[], accountId: number) =>
    e.filter((x) => x.account_id === accountId).reduce((s, x) => s + (x.debit ?? 0) - (x.credit ?? 0), 0);
  expect(net(posted.entries, id('Northside Checking'))).toBe(10000);
  expect(net(posted.entries, id('Truck Loan'))).toBe(-5000);
  expect(net(posted.entries, obe.id)).toBe(-6700);
  const totals = posted.entries.reduce((s, x) => s + (x.debit ?? 0) - (x.credit ?? 0), 0);
  expect(totals).toBe(0);

  // An earlier-dated entry: posting again needs the tick-box confirmation, then edits the same journal.
  const earlier = await request.post('/api/manual-journals', {
    headers,
    data: {
      date: '2025-12-15',
      journal_number: 'E2E-EARLY-1',
      publish: true,
      entries: [
        { index: 1, account_id: id('Northside Savings'), debit: 50 },
        { index: 2, account_id: id('Northside Checking'), credit: 50 },
      ],
    },
  });
  expect(earlier.ok(), await earlier.text()).toBe(true);

  await page.goto('/migration/opening-balances');
  await expect(page.getByText(/Opening balances were already posted/)).toBeVisible();
  await expect(page.getByLabel('Opening balances as of')).toHaveValue('2025-12-31');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByLabel('Debits, line 1')).toHaveValue('10000.00');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByTestId('ob-conflicts')).toContainText('1 transaction is already dated');
  await page.getByRole('button', { name: 'Replace opening balances' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Post anyway' })).toBeDisabled();
  await dialog.getByRole('checkbox').click();
  await dialog.getByRole('button', { name: 'Post anyway' }).click();
  await expect(page.getByText('Opening balances posted')).toBeVisible();
  const again = (await page.getByRole('link', { name: 'View journal entry' }).getAttribute('href'))!
    .split('/')
    .pop();
  expect(again).toBe(journalId);
  const reposted = await journal(journalId);
  expect(net(reposted.entries, obe.id)).toBe(-6700);
});
