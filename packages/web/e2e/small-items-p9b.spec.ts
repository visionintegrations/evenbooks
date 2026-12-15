import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { newCompany } from './session';

/** M8 P9b part 1 (design/m8-p9-small-items.md): switch company (G24), account numbers (G27), journal templates (G29). */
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

const section = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const saved = async (page: Page) => {
  await expect(page.getByText(/^Settings saved\.$/).last()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
};

/** Builds a second company for the signed-in user (POST /api/workspaces) and waits for it. */
async function secondCompany(request: APIRequestContext, headers: Record<string, string>, name: string) {
  const res = await request.post('/api/workspaces', {
    headers: { authorization: headers.authorization! },
    data: {
      name,
      location: 'US',
      base_currency: 'USD',
      timezone: 'America/New_York',
      fiscal_year: 'january',
      language: 'en',
    },
  });
  if (!res.ok()) throw new Error(`create workspace failed: ${res.status()} ${await res.text()}`);
  const created = await res.json();
  const organizationId = created.organization_id ?? created.organizationId;
  const jobId = created.job_id ?? created.jobId;
  let built = false;
  for (let i = 0; i < 150 && !built; i++) {
    const job = await request.get(`/api/workspaces/build/${jobId}`, {
      headers: { authorization: headers.authorization! },
    });
    if (job.ok()) {
      const j = await job.json();
      if (j.is_failed) throw new Error('second company build failed');
      built = Boolean(j.is_completed);
    } else if (job.status() < 500) {
      throw new Error(`build status failed: ${job.status()} ${await job.text()}`);
    }
    if (!built) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!built) throw new Error('second company build did not finish in 5 minutes');
  return {
    organizationId: String(organizationId),
    headers: { ...headers, 'organization-id': String(organizationId) },
  };
}

test('switch company: both companies listed, switching shows the other company’s customers', async ({
  page,
  request,
}) => {
  test.setTimeout(12 * 60_000);
  // `once`: the seeded session must not overwrite the company the app switched to on later page loads.
  const { headers } = await newCompany(request, page, { once: true });
  const second = await secondCompany(request, headers, 'Juniper Hill Gardens');
  const customer = async (h: Record<string, string>, display_name: string) => {
    const res = await request.post('/api/customers', {
      headers: h,
      data: { display_name, customer_type: 'business', currency_code: 'USD' },
    });
    expect(res.ok()).toBeTruthy();
  };
  await customer(headers, 'Quarry Road Cafe');
  await customer(second.headers, 'Tidewater Florists');

  // The top bar shows the open company; its menu lists both.
  await page.goto('/customers');
  await expect(page.getByTestId('company-name')).toHaveText('Evenbooks Web Test Co');
  await expect(page.getByText('Quarry Road Cafe')).toBeVisible();
  await page.getByTestId('company-name').click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: /Evenbooks Web Test Co/ })).toBeVisible();
  await menu.getByRole('menuitem', { name: /Juniper Hill Gardens/ }).click();

  // Switching opens Home for the other company; its customers replace the first company's.
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByTestId('company-name')).toHaveText('Juniper Hill Gardens');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('evenbooks.session') ?? '{}'));
  expect(stored.organizationId).toBe(second.organizationId);
  await page.goto('/customers');
  await expect(page.getByText('Tidewater Florists')).toBeVisible();
  await expect(page.getByText('Quarry Road Cafe')).toHaveCount(0);

  // Gear → Switch company lists both and opens the first one again.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Switch company' }).click();
  await expect(page.getByRole('heading', { name: /Switch company/ })).toBeVisible();
  const list = page.getByRole('list', { name: 'Your companies' });
  await expect(list.getByRole('listitem').filter({ hasText: 'Juniper Hill Gardens' })).toContainText(
    'Open now',
  );
  await list.getByRole('button', { name: 'Open Evenbooks Web Test Co' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByTestId('company-name')).toHaveText('Evenbooks Web Test Co');
  await page.goto('/customers');
  await expect(page.getByText('Quarry Road Cafe')).toBeVisible();
  await expect(page.getByText('Tidewater Florists')).toHaveCount(0);

  // A company the user can no longer open (here: made inactive by its owner) leaves the list.
  const off = await request.put(`/api/workspaces/${second.organizationId}/inactivate`, {
    headers: second.headers,
  });
  expect(off.ok()).toBeTruthy();
  await page.goto('/switch-company');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).not.toContainText('Juniper Hill Gardens');
});

test('account numbers: turning them on refuses an account without a number or with a duplicate', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const get = async (path: string) => (await request.get(path, { headers })).json();
  const setting = async (key: string) =>
    ((await get('/api/settings')) as { group: string; key: string; value: unknown }[]).find(
      (s) => s.group === 'accounts' && s.key === key,
    )?.value;
  const isOn = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

  // Settings → Advanced → Chart of accounts.
  await page.goto('/settings?tab=advanced');
  await expect(section(page, 'Chart of accounts')).toContainText('Off');
  await page.getByRole('button', { name: 'Edit Chart of accounts' }).click();
  await page.getByRole('checkbox', { name: 'Enable account numbers' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Chart of accounts')).toContainText('On');
  expect(isOn(await setting('account_code_required'))).toBe(true);
  expect(isOn(await setting('account_code_unique'))).toBe(true);

  // The engine refuses an account without a number, and a number already in use.
  const noNumber = await request.post('/api/accounts', {
    headers,
    data: { name: 'Parking fees', account_type: 'expense' },
  });
  expect(noNumber.status()).toBe(400);
  expect(await noNumber.text()).toContain('account_code_required');
  expect(
    (
      await request.post('/api/accounts', {
        headers,
        data: { name: 'Tolls', account_type: 'expense', code: '6410' },
      })
    ).ok(),
  ).toBeTruthy();
  const duplicate = await request.post('/api/accounts', {
    headers,
    data: { name: 'Bridge fees', account_type: 'expense', code: '6410' },
  });
  expect(duplicate.status()).toBe(400);
  expect(await duplicate.text()).toContain('account_code_not_unique');

  // The account form says the same.
  await page.goto('/chart-of-accounts');
  await page.getByRole('button', { name: 'New account' }).click();
  const dialog = page.getByRole('dialog', { name: 'New account' });
  await dialog.getByLabel('Account name').fill('Ferry fares');
  await dialog.getByLabel('Account type').selectOption({ label: 'Expenses' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Enter an account number')).toBeVisible();
  await dialog.getByLabel('Account number').fill('6410');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Another account already uses this number.').first()).toBeVisible();
  await dialog.getByLabel('Account number').fill('6420');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Account “Ferry fares” saved.')).toBeVisible();

  // Off again: a number is optional.
  await page.goto('/settings?tab=advanced');
  await page.getByRole('button', { name: 'Edit Chart of accounts' }).click();
  await page.getByRole('checkbox', { name: 'Enable account numbers' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved(page);
  await expect(section(page, 'Chart of accounts')).toContainText('Off');
  expect(isOn(await setting('account_code_required'))).toBe(false);
  expect(
    (
      await request.post('/api/accounts', {
        headers,
        data: { name: 'Parking fees', account_type: 'expense' },
      })
    ).ok(),
  ).toBeTruthy();
});

test('journal template: Make recurring saves an unscheduled template; Use creates a balanced entry', async ({
  page,
  request,
}) => {
  const { headers } = await newCompany(request, page);
  const journals = async () =>
    (await (await request.get('/api/manual-journals?page_size=50', { headers })).json()).data as {
      id: number;
    }[];

  // An unbalanced template is refused by the engine too.
  const accounts = (await (await request.get('/api/accounts?structure=flat', { headers })).json())
    .accounts as {
    id: number;
    slug: string;
  }[];
  const office = accounts.find((a) => a.slug === 'office-expenses')!;
  const bank = accounts.find((a) => a.slug === 'bank-account')!;
  const unbalanced = await request.post('/api/ob/recurring-transactions', {
    headers,
    data: {
      name: 'Lopsided',
      // Same body shape the web app sends (data/engine/recurring.ts).
      txnType: 'journal_entry',
      scheduleType: 'unscheduled',
      payload: {
        date: '2026-12-01',
        entries: [
          { index: 1, accountId: office.id, debit: 100 },
          { index: 2, accountId: bank.id, credit: 90 },
        ],
      },
    },
  });
  expect(unbalanced.status()).toBe(400);
  expect(await unbalanced.text()).toContain('RECURRING_JOURNAL_UNBALANCED');

  // Journal entry form → Make recurring checks the lines first.
  await page.goto('/journal-entries/new');
  await pick(page, 'Account, line 1', 'Office expenses');
  await page.getByLabel('Debits, line 1').fill('300');
  await page.getByRole('button', { name: 'Make recurring' }).click();
  await expect(page.getByText(/Add at least two lines: one debit and one credit/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await pick(page, 'Account, line 2', 'Bank Account');
  await expect(page.getByLabel('Credits, line 2')).toHaveValue('300.00');
  await page.locator('#je-memo').fill('Month-end cleaning accrual');
  await page.getByRole('button', { name: 'Make recurring' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('#rt-name')).toHaveValue('Month-end cleaning accrual');
  await dialog.locator('#rt-scheduleType').selectOption('unscheduled');
  await dialog.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByText('Recurring template “Month-end cleaning accrual” saved.')).toBeVisible();
  await expect(dialog).toBeHidden();
  // The form itself was not saved.
  expect(await journals()).toHaveLength(0);

  // Recurring transactions → Use creates the entry.
  await page.goto('/recurring');
  const row = page.getByRole('row').filter({ hasText: 'Month-end cleaning accrual' });
  await expect(row).toContainText('Unscheduled');
  await expect(row).toContainText('Journal Entry');
  await expect(row).toContainText('$300.00');
  await row.getByRole('button', { name: 'Use Month-end cleaning accrual' }).click();
  await expect(
    page.getByText(/^Journal Entry dated .+ created from “Month-end cleaning accrual”\.$/),
  ).toBeVisible();

  const list = await journals();
  expect(list).toHaveLength(1);
  const entry = await (await request.get(`/api/manual-journals/${list[0]!.id}`, { headers })).json();
  const debit = entry.entries.reduce((s: number, e: { debit: number | null }) => s + Number(e.debit ?? 0), 0);
  const credit = entry.entries.reduce(
    (s: number, e: { credit: number | null }) => s + Number(e.credit ?? 0),
    0,
  );
  expect(debit).toBe(300);
  expect(credit).toBe(300);
  expect(entry.description).toBe('Month-end cleaning accrual');
  // Dated today (allow for the server's time zone).
  const days = Math.abs(
    Date.parse(String(entry.date).slice(0, 10)) - Date.parse(new Date().toISOString().slice(0, 10)),
  );
  expect(days).toBeLessThanOrEqual(86_400_000);
});
