import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { MAILPIT_URL, mailedAuthPath } from './mailbox';
import { newCompany } from './session';

/**
 * M8 P1 "Get in" (design/m8-p1-get-in.md) against a live engine: sign up and set up a company, reset a forgotten
 * password, accept an invitation, and the account gate for a signed-in user with no company. Mailed links are read
 * from Mailpit (MAILPIT_URL) and opened on the web app's origin under the same path. Invented names only.
 */
// Building a company on a busy test stack alone can take minutes.
test.setTimeout(600_000);

const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const BUILD_TIMEOUT = 300_000;

type Res = Awaited<ReturnType<APIRequestContext['post']>>;
const ok = async (res: Res, what: string) => {
  const text = await res.text();
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${text}`);
  return text.trim() ? JSON.parse(text) : {};
};

async function apiSignup(request: APIRequestContext, email: string, password: string) {
  await ok(
    await request.post('/api/auth/signup', {
      data: { first_name: 'Get', last_name: 'In', email, password },
    }),
    'signup',
  );
}

/** Settings → Company name shows the company the session belongs to (read from the engine). */
async function expectCompanyName(page: Page, name: string) {
  await page.goto('/settings');
  await expect(page.getByRole('region', { name: 'Company name', exact: true })).toContainText(name, {
    timeout: 30_000,
  });
}

test('sign up → set up company → Home', async ({ page }) => {
  const t = tag();
  const email = `get-in.signup.${t}@example.test`;
  await page.goto('/signup');
  await page.getByLabel('First name').fill('Robin');
  await page.getByLabel('Last name').fill('Ash');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(`Pw-${t}-signup`);
  await page.getByRole('button', { name: 'Create company' }).click();

  // The account gate sends a new account to company setup.
  await expect(page).toHaveURL(/\/setup$/, { timeout: 60_000 });
  await page.getByLabel('Business name').fill(`Juniper Field Studio ${t}`);
  await page.getByLabel('Industry (optional)').fill('Arts and crafts');
  await page.getByLabel('Country').selectOption('US');
  await expect(page.getByLabel('Home currency')).toHaveValue('USD');
  await page.getByRole('button', { name: 'Set up company' }).click();
  await expect(page.getByRole('heading', { name: /^Setting up|^Your company is ready/ })).toBeVisible();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: BUILD_TIMEOUT });
  await expectCompanyName(page, `Juniper Field Studio ${t}`);
});

test('a signed-in user with no company goes to /setup, never signed out', async ({ page, request }) => {
  const t = tag();
  const email = `get-in.nocompany.${t}@example.test`;
  const password = `Pw-${t}-nocompany`;
  await apiSignup(request, email, password);
  const s = await ok(await request.post('/api/auth/signin', { data: { email, password } }), 'signin');
  const session = { mode: 'api', token: s.access_token, organizationId: s.organization_id, email };
  await page.addInitScript(
    (value) => localStorage.setItem('evenbooks.session', value),
    JSON.stringify(session),
  );
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('heading', { name: 'Set up your company' })).toBeVisible();
  await page.goto('/customers');
  await expect(page).toHaveURL(/\/setup$/);
  expect(await page.evaluate(() => localStorage.getItem('evenbooks.session'))).not.toBeNull();
});

test('forgot password → mailed link → new password works, old one does not', async ({ page, request }) => {
  test.skip(!MAILPIT_URL, 'MAILPIT_URL is not set: no mailbox to read the reset link from.');
  const t = tag();
  const email = `get-in.reset.${t}@example.test`;
  const oldPassword = `Pw-${t}-old`;
  const newPassword = `Pw-${t}-new-one`;
  await apiSignup(request, email, oldPassword);
  const since = new Date(Date.now() - 5_000).toISOString();

  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText(/If an account uses that email, we sent a link/)).toBeVisible();

  const link = await mailedAuthPath(request, email, { after: since, prefix: '/auth/reset_password/' });
  expect(link).toMatch(/^\/auth\/reset_password\//);
  await page.goto(link);
  await page.getByLabel('New password').fill(newPassword);
  await page.getByLabel('Confirm password').fill(newPassword);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('heading', { name: 'Password saved' })).toBeVisible();

  const withNew = await request.post('/api/auth/signin', { data: { email, password: newPassword } });
  expect(withNew.ok()).toBe(true);
  const withOld = await request.post('/api/auth/signin', { data: { email, password: oldPassword } });
  expect(withOld.ok()).toBe(false);

  // The same link a second time is used up.
  await page.goto(link);
  await page.getByLabel('New password').fill(`${newPassword}-2`);
  await page.getByLabel('Confirm password').fill(`${newPassword}-2`);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
});

test('accept an invitation → Home of the inviting company', async ({ browser, page, request }) => {
  test.skip(!MAILPIT_URL, 'MAILPIT_URL is not set: no mailbox to read the invitation from.');
  // The owner's session lives in its own browser context so it can't leak into the invitee's page.
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  const { headers } = await newCompany(request, ownerPage);
  await ownerContext.close();

  const rolesBody = await ok(await request.get('/api/roles', { headers }), 'roles');
  const roles = (Array.isArray(rolesBody) ? rolesBody : (rolesBody.roles ?? rolesBody.data ?? [])) as {
    id: number;
  }[];
  expect(roles.length).toBeGreaterThan(0);

  const t = tag();
  const email = `get-in.invitee.${t}@example.test`;
  const since = new Date(Date.now() - 5_000).toISOString();
  await ok(await request.patch('/api/invite', { headers, data: { email, role_id: roles[0]!.id } }), 'invite');

  const link = await mailedAuthPath(request, email, { after: since, prefix: '/auth/invite/' });
  expect(link).toMatch(/^\/auth\/invite\/[^/]+\/accept$/);
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Join Evenbooks Web Test Co' })).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await page.getByLabel('First name').fill('Sam');
  await page.getByLabel('Last name').fill('Reed');
  await page.getByLabel('Password').fill(`Pw-${t}-invitee`);
  await page.getByRole('button', { name: 'Join company' }).click();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  await expectCompanyName(page, 'Evenbooks Web Test Co');
});

/**
 * Local only: needs a stack with SIGNUP_EMAIL_CONFIRMATION=true (CI keeps it off, or every other spec's
 * `newCompany()` would stop at the confirmation step). Run with E2E_SIGNUP_CONFIRMATION=1 and MAILPIT_URL.
 */
test('sign up with email confirmation → /verify-email → mailed link → setup', async ({ page, request }) => {
  test.skip(
    process.env.E2E_SIGNUP_CONFIRMATION !== '1' || !MAILPIT_URL,
    'Needs E2E_SIGNUP_CONFIRMATION=1, MAILPIT_URL and a stack with email confirmation on.',
  );
  const t = tag();
  const email = `get-in.confirm.${t}@example.test`;
  const since = new Date(Date.now() - 5_000).toISOString();
  await page.goto('/signup');
  await page.getByLabel('First name').fill('Robin');
  await page.getByLabel('Last name').fill('Ash');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(`Pw-${t}-confirm`);
  await page.getByRole('button', { name: 'Create company' }).click();
  await expect(page).toHaveURL(/\/verify-email$/, { timeout: 60_000 });
  await expect(page.getByText(email)).toBeVisible();

  const link = await mailedAuthPath(request, email, { after: since, prefix: '/auth/email_confirmation?' });
  expect(link).toMatch(/^\/auth\/email_confirmation\?/);
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Email confirmed' })).toBeVisible();
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/setup$/);
});
